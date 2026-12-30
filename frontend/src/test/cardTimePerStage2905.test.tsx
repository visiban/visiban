import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import type { Card, CardStageHistory, CardStageSegment, Column } from '../types'

vi.mock('../api/cards', () => ({ getCardStageHistory: vi.fn() }))

import { getCardStageHistory } from '../api/cards'
import CardTimePerStage from '../components/Card/CardTimePerStage'

const mockGet = getCardStageHistory as ReturnType<typeof vi.fn>
const DAY = 86_400_000
const t0 = Date.parse('2026-01-01T00:00:00Z')
const at = (day: number) => new Date(t0 + day * DAY).toISOString()
const prefs = { date_format: 'YYYY-MM-DD', time_format: '24h', timezone: 'UTC' }
const col = (id: number, name: string) => ({ id, uid: `col${id}`, name, position: id }) as unknown as Column
const columns = [col(1, 'Todo'), col(2, 'Doing'), col(3, 'Done')]
const card = (over: Partial<Card> = {}) =>
  ({ id: 9, column: 2, swimlane: 5, version: 1, archived_at: null, blocked_at: null, created_at: at(0), ...over }) as unknown as Card
/** A stay in `column` from day `from` to day `to` (null: still there). */
const seg = (column: number, from: number | null, to: number | null, over: Partial<CardStageSegment> = {}): CardStageSegment => ({
  column_uid: `col${column}`, column_name: columns[column - 1].name, swimlane_id: 5, swimlane_name: 'East',
  entered_at: from === null ? null : at(from), left_at: to === null ? null : at(to), measured: true, restored: false, ...over,
})
const west = { swimlane_id: 6, swimlane_name: 'West' }
const history = (segments: CardStageSegment[], blocked: [number, number | null][] = []): CardStageHistory => ({
  segments, blocked_spans: blocked.map(([from, to]) => ({ started_at: at(from), ended_at: to === null ? null : at(to) })),
})

const show = async (h: CardStageHistory, c: Card = card()) => {
  mockGet.mockResolvedValue(h)
  const view = render(<CardTimePerStage boardId={1} card={c} columns={columns} userPrefs={prefs} />)
  await waitFor(() => expect(screen.getByTestId('card-time-per-stage')).toHaveAttribute('aria-busy', 'false'))
  return view
}
/** Each visit's lines of text, in order. */
const rows = () => screen.queryAllByTestId('time-per-stage-visit').map((li) => [
  Array.from(li.firstElementChild!.children).map((c) => c.textContent).join(' | '),
  ...Array.from(li.lastElementChild!.children).map((p) => p.textContent),
])
const segments = () => screen.queryAllByTestId('time-per-stage-segment')

describe('CardTimePerStage (#2905, #1388)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(t0 + 10 * DAY)
    mockGet.mockReset()
  })
  afterEach(() => { vi.useRealTimers() })

  it('shows a skeleton while loading, then every visit oldest first with the current one marked', async () => {
    let resolve: (v: CardStageHistory) => void = () => {}
    mockGet.mockReturnValue(new Promise((r) => { resolve = r }))
    render(<CardTimePerStage boardId={1} card={card()} columns={columns} userPrefs={prefs} />)
    expect(screen.getByRole('heading', { name: 'Time per column' })).toBeInTheDocument()
    expect(screen.getByTestId('card-time-per-stage')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('time-per-stage-skeleton')).toBeInTheDocument()
    resolve(history([seg(1, 0, 3), seg(2, 3, null)]))
    expect(await screen.findByRole('img', { name: 'Time per column, 2 visits. Details in the list below.' })).toBeInTheDocument()
    expect(screen.getByTestId('card-time-per-stage')).toHaveAttribute('aria-busy', 'false')
    expect(rows()).toEqual([
      ['Todo | 3 d', '2026-01-01 00:00 to 2026-01-04 00:00'],
      ['Doing (current) | 7 d', 'Since 2026-01-04 00:00'],
    ])
    expect(screen.getByRole('list', { name: 'Time per column' }).tagName).toBe('OL')
    expect(segments().map((s) => [s.dataset.current, s.style.flexGrow])).toEqual([['false', String(3 * DAY)], ['true', String(7 * DAY)]])
    expect(mockGet).toHaveBeenCalledWith(1, 9)
  })

  it('counts visits to a revisited column on the first row of each, not for a lane change or an archive gap', async () => {
    await show(history([
      seg(2, 0, 1), seg(2, 1, 3, west), seg(1, 3, 4, west), seg(2, 4, 6, west), seg(2, 8, null, west),
    ]))
    expect(rows()).toEqual([
      ['Doing | 1 d', '2026-01-01 00:00 to 2026-01-02 00:00', 'Lane: East', 'Visit 1 of 2, 7 d in total'],
      ['Lane change in Doing: East to West | 2 d', '2026-01-02 00:00 to 2026-01-04 00:00'],
      ['Todo | 1 d', '2026-01-04 00:00 to 2026-01-05 00:00', 'Lane: West'],
      ['Doing | 2 d', '2026-01-05 00:00 to 2026-01-07 00:00', 'Lane: West', 'Visit 2 of 2, 7 d in total'],
      ['Doing (current) | 2 d', 'Restored from archive', 'Since 2026-01-09 00:00', 'Lane: West'],
    ])
    // A lane change has its own mark and no gap; a column change has the gap.
    expect(segments().map((s) => [s.dataset.laneChange, s.style.marginLeft])).toEqual([
      [undefined, '0px'], ['true', '0px'], [undefined, '3px'], [undefined, '3px'], [undefined, '3px'],
    ])
    expect(segments()[1].firstElementChild).toHaveClass('border-l-2', 'border-fg')
  })

  it('names no lane when the card never changed lane, and says when a lane it left was deleted', async () => {
    const { unmount } = await show(history([seg(1, 0, 3), seg(2, 3, null)]))
    expect(screen.queryByText(/^Lane/)).not.toBeInTheDocument()
    unmount()
    await show(history([seg(2, 0, 3, { swimlane_id: null, swimlane_name: '' }), seg(2, 3, null)]))
    expect(rows()[1][0]).toBe('Lane change in Doing: a deleted lane to East (current) | 7 d')
  })

  it('ends an archived card at the archive, with no current visit', async () => {
    await show(history([seg(1, 0, 3), seg(2, 3, 5)]), card({ archived_at: at(5) }))
    expect(rows()[1]).toEqual(['Doing | 2 d', '2026-01-04 00:00 to 2026-01-06 00:00 (archived)'])
    expect(segments().map((s) => s.dataset.current)).toEqual(['false', 'false'])
  })

  it('lists blocked time inside each visit, clipped to it, and draws it under the bar', async () => {
    await show(history([seg(1, 0, 4), seg(2, 4, null)], [[1, 2], [3, 6], [9.5, null]]))
    expect(rows().map((r) => r.slice(2))).toEqual([
      ['Blocked 1 d, 2026-01-02 00:00 to 2026-01-03 00:00', 'Blocked 1 d, 2026-01-04 00:00 to 2026-01-05 00:00'],
      ['Blocked 2 d, 2026-01-05 00:00 to 2026-01-07 00:00', 'Blocked <1 d, since 2026-01-10 12:00'],
    ])
    const strips = within(segments()[0]).getAllByTestId('time-per-stage-blocked')
    expect(strips.map((s) => [s.style.left, s.style.width])).toEqual([['25%', '25%'], ['75%', '25%']])
  })

  it('lists a block once when the current stay and the one before it have no known times', async () => {
    const unknown = { measured: false }
    await show(history([seg(1, 0, 10), seg(2, 10, null, unknown), seg(3, null, null, unknown)], [[5, 8]]))
    expect(screen.getAllByText(/blocked/i)).toHaveLength(1)
    expect(within(screen.getAllByTestId('time-per-stage-visit')[0]).getByText(/blocked/i)).toBeInTheDocument()
  })

  it('counts a touching stay with no restore on record as a return, not a restore from archive', async () => {
    await show(history([seg(2, 0, 3, { measured: false }), seg(2, 3, null)]))
    expect(screen.getByText('Visit 1 of 2')).toBeInTheDocument()
    expect(screen.getByText('Visit 2 of 2')).toBeInTheDocument()
    expect(screen.queryByText('Restored from archive')).not.toBeInTheDocument()
    expect(screen.getByText('Returned here; the trip in between was not recorded')).toBeInTheDocument()
  })

  it('does not read a return to another lane after an unrecorded move as a lane change (#3340)', async () => {
    await show(history([seg(2, 0, 3, { measured: false }), seg(2, 3, null, west)]))
    expect(rows()).toEqual([
      ['Doing | Not measured', '2026-01-01 00:00 to 2026-01-04 00:00', 'Lane: East', 'Visit 1 of 2'],
      ['Doing (current) | 7 d', 'Returned here; the trip in between was not recorded', 'Since 2026-01-04 00:00', 'Lane: West', 'Visit 2 of 2'],
    ])
    expect(screen.queryByText(/Lane change/)).not.toBeInTheDocument()
    expect(segments().every((s) => s.dataset.laneChange === undefined)).toBe(true)
  })

  it('still reads the lane parts of one unmeasured stay as a lane change (#3340)', async () => {
    await show(history([seg(2, 0, 1, { measured: false }), seg(2, 1, 3, { ...west, measured: false }), seg(1, 3, null, west)]))
    expect(rows()[1][0]).toBe('Lane change in Doing: East to West | Not measured')
    expect(screen.queryByText(/not recorded/)).not.toBeInTheDocument()
  })

  it('keeps each row self-explaining when the list is cut to the latest 8 (#3338, #3340)', async () => {
    const before = Array.from({ length: 3 }, (_, i) => seg(i % 2 === 0 ? 1 : 3, i, i + 1))
    const after = Array.from({ length: 5 }, (_, i) => seg(i % 2 === 0 ? 1 : 3, 5 + i * 0.5, 5.5 + i * 0.5))
    // The row that first names Doing (index 3) falls just outside the latest 8; the lane change and the return are inside.
    await show(history([...before, seg(2, 3, 4), seg(2, 4, 5, west), ...after, seg(2, 7.5, 8, { measured: false }), seg(2, 8, null)]))
    expect(rows()).toHaveLength(8)
    expect(rows().map((r) => r[0])).toContain('Lane change in Doing: East to West | 1 d')
    expect(rows().at(-1)).toContain('Returned here; the trip in between was not recorded')
  })

  it('labels a restore with no archive on record, without counting a new visit', async () => {
    await show(history([seg(2, 0, 3, { measured: false }), seg(2, 3, null, { restored: true })]))
    expect(screen.getByText('Restored from archive')).toBeInTheDocument()
    expect(screen.queryByText(/^Visit /)).not.toBeInTheDocument()
  })

  it('gives no repeat total when a stay in that column is unmeasured', async () => {
    await show(history([seg(2, 0, 3, { measured: false }), seg(1, 3, 4), seg(2, 4, null)]))
    expect(screen.getByText('Visit 1 of 2')).toBeInTheDocument()
    expect(screen.getByText('Visit 2 of 2')).toBeInTheDocument()
    expect(screen.queryByText(/in total/)).not.toBeInTheDocument()
  })

  it('draws no blocked strip for a card that was never blocked', async () => {
    await show(history([seg(2, 0, null)]))
    expect(segments()[0].children).toHaveLength(1)
  })

  it('leaves an unmeasured visit off the bar and says so in the list', async () => {
    await show(history([seg(1, 0, 3), seg(1, 3, null, { measured: false, restored: true }), seg(2, null, null, { measured: false })], [[9, null]]))
    expect(segments()).toHaveLength(1)
    expect(rows()).toEqual([
      ['Todo | 3 d', '2026-01-01 00:00 to 2026-01-04 00:00'],
      ['Todo | Not measured', 'Restored from archive', 'From 2026-01-04 00:00, end not recorded'],
      ['Doing (current) | Not measured', 'Entry not recorded', 'Blocked 1 d, since 2026-01-10 00:00'],
    ])
  })

  it('shows the list with no bar when nothing was measured', async () => {
    await show(history([seg(2, null, null, { measured: false })]))
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(rows()).toEqual([['Doing (current) | Not measured', 'Entry not recorded']])
  })

  it('shows the latest 8 visits until the earlier ones are asked for, again for each card', async () => {
    const many = history(Array.from({ length: 10 }, (_, i) => seg((i % 2) + 1, i, i === 9 ? null : i + 1)))
    const { rerender } = await show(many)
    expect(rows()).toHaveLength(8)
    const toggle = screen.getByRole('button', { name: 'Show 2 earlier visits' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAttribute('aria-controls', screen.getByRole('list').id)
    fireEvent.click(toggle)
    expect(rows()).toHaveLength(10)
    expect(screen.getByRole('button', { name: 'Show fewer' })).toHaveAttribute('aria-expanded', 'true')
    rerender(<CardTimePerStage boardId={1} card={card({ id: 10 })} columns={columns} userPrefs={prefs} />)
    // Never the last card's visits while this one's load.
    expect(rows()).toHaveLength(0)
    expect(await screen.findByRole('button', { name: 'Show 2 earlier visits' })).toBeInTheDocument()
  })

  it('says "1 earlier visit" and "1 visit" in the singular, and thins a very long bar', async () => {
    const { unmount } = await show(history(Array.from({ length: 9 }, (_, i) => seg((i % 2) + 1, i, i === 8 ? null : i + 1))))
    expect(screen.getByRole('button', { name: 'Show 1 earlier visit' })).toBeInTheDocument()
    unmount()
    const one = await show(history([seg(2, 0, null)]))
    expect(screen.getByRole('img', { name: 'Time per column, 1 visit. Details in the list below.' })).toBeInTheDocument()
    one.unmount()
    const gaps = await show(history(Array.from({ length: 41 }, (_, i) => seg((i % 2) + 1, i / 10, i === 40 ? null : (i + 1) / 10))))
    expect([segments()[1].style.minWidth, segments()[1].style.marginLeft]).toEqual(['3px', '1px'])
    gaps.unmount()
    await show(history(Array.from({ length: 61 }, (_, i) => seg((i % 2) + 1, i / 10, i === 60 ? null : (i + 1) / 10))))
    expect(segments()[1].style.minWidth).toBe('1px')
  })

  it('keeps a deleted column by its last name and follows a rename of a live one', async () => {
    mockGet.mockResolvedValue(history([seg(1, 0, 3, { column_uid: null, column_name: 'Gone' }), seg(2, 3, 5), seg(3, 5, null, { column_uid: null, column_name: '' })]))
    render(<CardTimePerStage boardId={1} card={card()} columns={[{ ...columns[1], name: 'Building' }]} />)
    await screen.findByRole('img')
    expect(rows().map((r) => r[0])).toEqual(['Gone | 3 d', 'Building | 2 d', 'Deleted column (current) | 5 d'])
  })

  it('says so when there is nothing to show', async () => {
    await show(history([]))
    expect(screen.getByText('No movement recorded yet.')).toBeInTheDocument()
  })

  it('shows a failed read with Retry, never an empty list, and Retry reads again', async () => {
    mockGet.mockRejectedValueOnce(new Error('down'))
    const onErrorChange = vi.fn()
    render(<CardTimePerStage boardId={1} card={card()} columns={columns} onErrorChange={onErrorChange} />)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Failed to load time per column. Please try again.'))
    expect(onErrorChange).toHaveBeenLastCalledWith(true)
    expect(screen.queryByText('No movement recorded yet.')).not.toBeInTheDocument()
    mockGet.mockResolvedValueOnce(history([seg(1, 0, 3), seg(2, 3, null)]))
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('img')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(onErrorChange).toHaveBeenLastCalledWith(false)
    expect(mockGet).toHaveBeenCalledTimes(2)
    // Focus moved to the heading before Retry unmounted.
    expect(screen.getByRole('heading', { name: 'Time per column' })).toHaveFocus()
  })

  it.each([
    ['moves', { column: 3, version: 2 }],
    ['is archived', { archived_at: at(9) }],
    ['is blocked', { blocked_at: at(9) }],
  ])('reads again when the card %s', async (_, change) => {
    const { rerender } = await show(history([]))
    expect(mockGet).toHaveBeenCalledTimes(1)
    rerender(<CardTimePerStage boardId={1} card={card(change as Partial<Card>)} columns={columns} />)
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2))
  })
})
