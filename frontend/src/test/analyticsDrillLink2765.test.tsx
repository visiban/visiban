import { describe, expect, it, vi, beforeEach } from 'vitest'
import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../api/cards', () => ({ getCardTimeline: vi.fn(() => Promise.resolve({ count: 0, next: null, previous: null, results: [] })) }))

import { getCardTimeline } from '../api/cards'
import FlowDrillDrawer from '../components/Board/flowMetrics/FlowDrillDrawer'
import type { DrillSelection } from '../components/Board/flowMetrics/FlowDrillDrawer'
import { buildColumnSelection, dwellEntries, resolveDrillLink } from '../components/Board/flowMetrics/columnDrill'
import {
  ANALYTICS_PARAM_NAMES, analyticsShareUrl, clearAnalyticsParams, parseDrillLink, writeDrillLink,
} from '../components/Board/flowMetrics/analyticsUrlState'
import type { FlowAgeSample, FlowCard, FlowDwell, FlowWipAge } from '../types'

const p = (p50: number | null) => ({ p50, p85: null, p95: null })
const gated = (work: number | null, wait: number | null, unrecorded: number, subs: [string, boolean, number, number][]) => ({
  column_uid: 'build', value_days: (work ?? 0) + (wait ?? 0) + unrecorded,
  work_days: work, wait_days: wait, unrecorded_days: unrecorded,
  sub_columns: subs.map(([uid, isWait, days, blocked]) => ({ sub_column_uid: uid, is_wait: isWait, value_days: days, blocked_days: blocked })),
})
const sample = (uid: string, days: number, entry = gated(2, 3, 0, [['doing', false, 2, 1], ['ready', true, 3, 0]])): FlowAgeSample => ({
  card_uid: uid, column_uid: 'build', value_days: days, start: '2026-11-01T00:00:00Z',
  dwell_by_column: [{ column_uid: 'todo', value_days: 1 }, entry], is_blocked: false, blocked_days: 1,
})
const card = (id: number, uid: string, title: string): FlowCard => ({ id, uid, title, assignee: null, archived: false } as unknown as FlowCard)
const samples = [sample('c1', 9), sample('c2', 8), sample('c3', 7, gated(null, null, 6, []))]
const wipAge = {
  columns: [{ column_uid: 'todo', column_name: 'Up next', wip_count: 0 }, { column_uid: 'build', column_name: 'Build', wip_count: 3 }],
  samples, cycle_time_percentiles: p(null), cards: [],
} as unknown as FlowWipAge
const dwell = {
  definition: '', sample_size: 20, excluded_incomplete_history: 0,
  columns: [{ column_uid: 'build', column_name: 'Build', sample_size: 86, percentiles: p(6), work_percentiles: p(3), wait_percentiles: p(2), split_sample_size: 74 }],
} as unknown as FlowDwell
const boardColumns = [{ id: 1, sub_columns: [{ id: 1, uid: 'doing', position: 0, name: 'Doing' }, { id: 2, uid: 'ready', position: 1, name: 'Ready' }] }]
const cards = new Map([card(11, 'c1', 'Oldest'), card(12, 'c2', 'Second'), card(13, 'c3', 'Third')].map((c) => [c.uid, c]))
const data = { cumulative: undefined, dwell, wipAge, columns: [], days: 90 }

function Host({ pick, onCopyLink }: { pick: DrillSelection; onCopyLink?: () => Promise<void> }) {
  const [drill, setDrill] = useState<DrillSelection | null>(pick)
  return drill ? (
    <FlowDrillDrawer boardId={1} selection={drill} cards={cards} onChange={setDrill} onClose={() => setDrill(null)} onOpenCard={() => {}} columns={boardColumns} onCopyLink={onCopyLink} />
  ) : <p>closed</p>
}

beforeEach(() => { vi.mocked(getCardTimeline).mockClear() })

describe('per-card split (#2765)', () => {
  it('maps a gated entry to a split and leaves a plain one alone', () => {
    const [plain, build] = dwellEntries(samples[0].dwell_by_column, new Map([['build', 'Build']]))
    expect(plain).toEqual({ uid: 'todo', name: 'Deleted column', days: 1 })
    expect(build.split).toEqual({
      work: 2, wait: 3, unrecorded: 0,
      subColumns: [{ uid: 'doing', isWait: false, days: 2, blockedDays: 1 }, { uid: 'ready', isWait: true, days: 3, blockedDays: 0 }],
    })
    // An older server sends no split keys: no split, not a zero one.
    expect(dwellEntries([{ column_uid: 'build', value_days: 4 }], new Map())[0].split).toBeUndefined()
  })

  it("shows the split under a gated stage in a card's Time per column", () => {
    const selection = { kind: 'card' as const, uid: 'c1', facts: [], dwell: dwellEntries(samples[0].dwell_by_column, new Map([['build', 'Build']])) }
    render(<Host pick={selection} />)
    const split = screen.getByTestId('card-split')
    expect(split).toHaveTextContent('Work 2.0d · wait 3.0d')
    expect(split).toHaveTextContent('Doing 2.0d (1.0d blocked) · Ready 3.0d')
    expect(split).not.toHaveTextContent('unrecorded')
  })

  it('names the time by what the record can name, and keeps the totals (#3719)', () => {
    const entry = {
      ...gated(2, 3, 0, [['ready', false, 2, 1], ['gone', true, 3, 0]]),
      time_by_sub_column: [
        { sub_column_uid: 'doing', value_days: 2, blocked_days: 1 },
        { sub_column_uid: null, value_days: 3, blocked_days: 0 },
      ],
    }
    const subsWithGone = gated(2, 3, 0, [['ready', false, 2, 1], ['doing', true, 3, 0]])
    const dwell = dwellEntries([{ ...entry, sub_columns: subsWithGone.sub_columns }], new Map())
    render(<Host pick={{ kind: 'card', uid: 'c1', facts: [], dwell }} />)
    const split = screen.getByTestId('card-split')
    expect(split).toHaveTextContent('Work 2.0d · wait 3.0d')
    expect(split).toHaveTextContent('Doing 2.0d (1.0d blocked) · sub-column not known 3.0d')
    expect(split).not.toHaveTextContent('Ready')
    expect(split).not.toHaveTextContent('unrecorded')
  })

  it('names no sub-column when the page passed no board columns (#3719)', () => {
    const entry = { ...gated(2, 3, 0, [['doing', false, 2, 0]]), time_by_sub_column: [{ sub_column_uid: 'doing', value_days: 2, blocked_days: 0 }] }
    const selection = { kind: 'card' as const, uid: 'c1', facts: [], dwell: dwellEntries([entry], new Map()) }
    render(<FlowDrillDrawer boardId={1} selection={selection} cards={cards} onChange={() => {}} onClose={() => {}} />)
    const split = screen.getByTestId('card-split')
    expect(split).toHaveTextContent('Work 2.0d · wait 3.0d')
    expect(split).not.toHaveTextContent('sub-column not known')
  })

  it('says the split is unknown without a record, and gives an unnamed sub-column to no record', () => {
    const unknown = dwellEntries([gated(null, null, 6, [])], new Map())
    const { unmount } = render(<Host pick={{ kind: 'card', uid: 'c3', facts: [], dwell: unknown }} />)
    expect(screen.getByTestId('card-split')).toHaveTextContent("Work and wait are unknown: none of this column's time was recorded by sub-column.")
    unmount()
    const deleted = dwellEntries([gated(2, 3, 1, [['doing', false, 2, 0], ['gone', true, 3, 0]])], new Map())
    render(<Host pick={{ kind: 'card', uid: 'c1', facts: [], dwell: deleted }} />)
    expect(screen.getByTestId('card-split')).toHaveTextContent('Work 2.0d · wait 0.0d · unrecorded 4.0d')
  })

  it('shows a stage whose zero-time sub-column rows the server omitted as time, not as unrecorded', () => {
    // Ready is defined on the board but the card never held it, so the server sent no row for it.
    const entries = dwellEntries([gated(2, 0, 0, [['doing', false, 2, 1]])], new Map())
    render(<Host pick={{ kind: 'card', uid: 'c1', facts: [], dwell: entries }} />)
    const split = screen.getByTestId('card-split')
    expect(split).toHaveTextContent('Work 2.0d · wait 0.0d')
    expect(split).toHaveTextContent('Doing 2.0d (1.0d blocked)')
    expect(split).not.toHaveTextContent('Ready')
    expect(split).not.toHaveTextContent('unrecorded')
  })

  it('shows a recorded card with every row omitted as zero work and wait, not unknown', () => {
    const entries = dwellEntries([gated(0, 0, 0, [])], new Map())
    render(<Host pick={{ kind: 'card', uid: 'c1', facts: [], dwell: entries }} />)
    const split = screen.getByTestId('card-split')
    expect(split).toHaveTextContent('Work 0.0d · wait 0.0d')
    expect(split).not.toHaveTextContent('Work and wait are unknown')
  })
})

describe('column drawer expand-in-place (#2765)', () => {
  it('expands one row at a time, reads the timeline on expand, and Escape collapses before it closes', async () => {
    render(<Host pick={buildColumnSelection('build', data)} />)
    const dialog = within(screen.getByRole('dialog'))
    expect(getCardTimeline).not.toHaveBeenCalled()
    const second = dialog.getByRole('button', { name: /Second/ })
    expect(second).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(second)
    expect(second).toHaveAttribute('aria-expanded', 'true')
    expect(second).toHaveClass('bg-sunken')
    const region = dialog.getByRole('region', { name: 'Second details' })
    expect(region).toHaveTextContent('In Build: 5.0d of 8.0d in progress')
    expect(within(region).getByTestId('card-split')).toHaveTextContent('Work 2.0d · wait 3.0d')
    expect(getCardTimeline).toHaveBeenCalledWith(1, 12, expect.anything())
    await within(region).findByText('No recorded transitions.')
    await userEvent.click(dialog.getByRole('button', { name: /Third/ }))
    expect(second).toHaveAttribute('aria-expanded', 'false')
    expect(dialog.getByRole('region', { name: 'Third details' })).toHaveTextContent('Work and wait are unknown')
    await userEvent.keyboard('{Escape}')
    expect(dialog.queryByRole('region', { name: 'Third details' })).toBeNull()
    expect(dialog.getByRole('button', { name: /Third/ })).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(screen.getByText('closed')).toBeInTheDocument()
  })

  it("shows the oldest card's split and the date-free sample sentence", () => {
    render(<Host pick={buildColumnSelection('build', data)} />)
    const oldest = screen.getByRole('region', { name: 'Oldest card' })
    expect(within(oldest).getByTestId('card-split')).toHaveTextContent('Work 2.0d · wait 3.0d')
    expect(screen.getByTestId('column-split-sample')).toHaveTextContent(
      'Work and wait come from 74 visits to Build that ended in the last 90 days and have a sub-column record. 12 visits without one are left out.',
    )
  })

  it('words a stage with no recorded visit, and one with every visit recorded', () => {
    const none = { ...dwell, columns: [{ ...dwell.columns[0], split_sample_size: 0 }] } as FlowDwell
    const { unmount } = render(<Host pick={buildColumnSelection('build', { ...data, dwell: none })} />)
    expect(screen.getByTestId('column-split-sample')).toHaveTextContent('No visit to Build that ended in the last 90 days has a sub-column record yet')
    unmount()
    const all = { ...dwell, columns: [{ ...dwell.columns[0], split_sample_size: 86 }] } as FlowDwell
    render(<Host pick={buildColumnSelection('build', { ...data, days: undefined, dwell: all })} />)
    expect(screen.getByTestId('column-split-sample')).toHaveTextContent('come from 86 visits to Build that ended in this period and have a sub-column record.')
    expect(screen.getByTestId('column-split-sample')).not.toHaveTextContent('left out')
  })
})

describe('drill link (#2765)', () => {
  it('wraps a long card title in its row rather than clipping it (#2747)', () => {
    const long = 'A card title long enough that a 540px drawer row cannot hold it on one line at all'
    const titled = new Map(cards)
    titled.set('c2', card(12, 'c2', long))
    render(<FlowDrillDrawer boardId={1} selection={buildColumnSelection('build', data)} cards={titled} onChange={() => {}} onClose={() => {}} columns={boardColumns} />)
    const name = screen.getByText(long)
    expect(name).toHaveClass('break-words')
    expect(name).not.toHaveClass('truncate')
  })

  it('parses only uid-shaped values and a card only with a column', () => {
    expect(parseDrillLink(new URLSearchParams('a_drill=build&a_card=c2'))).toEqual({ column: 'build', card: 'c2' })
    expect(parseDrillLink(new URLSearchParams('a_card=c2'))).toBeNull()
    expect(parseDrillLink(new URLSearchParams('a_drill=../x'))).toBeNull()
    expect(parseDrillLink(new URLSearchParams('a_drill=build&a_card=1/2'))).toEqual({ column: 'build', card: null })
    const next = new URLSearchParams('view=analytics&a_card=old')
    writeDrillLink(next, { column: 'build', card: null })
    expect(next.toString()).toBe('view=analytics&a_drill=build')
    writeDrillLink(next, null)
    expect(next.toString()).toBe('view=analytics')
    expect(ANALYTICS_PARAM_NAMES).toEqual(expect.arrayContaining(['a_drill', 'a_card']))
    const leaving = new URLSearchParams('a_drill=build&a_card=c1')
    clearAnalyticsParams(leaving)
    expect(leaving.toString()).toBe('')
  })

  it('builds the shared link from an allowlist of params', () => {
    const url = analyticsShareUrl(
      new URLSearchParams('view=analytics&card=999&a_days=30&a_drill=build&a_card=c2&utm=x'),
      { origin: 'https://kb.example', pathname: '/boards/7' },
    )
    expect(url).toBe('https://kb.example/boards/7?view=analytics&a_days=30&a_drill=build&a_card=c2')
  })

  it('resolves a link against the loaded samples only', () => {
    expect(resolveDrillLink({ column: 'nope', card: null }, data)).toBeNull()
    expect(resolveDrillLink({ column: 'build', card: null }, data)?.expanded).toBeUndefined()
    expect(resolveDrillLink({ column: 'build', card: 'c2' }, data)?.expanded).toBe('c2')
    // A foreign, finished, filtered or unsampled card: one notice, no request.
    const missing = resolveDrillLink({ column: 'build', card: 'foreign' }, data)
    expect(missing?.linkMissing).toBe(true)
    render(<Host pick={missing!} />)
    expect(screen.getByText(/The linked card is not listed here/)).toBeInTheDocument()
    expect(getCardTimeline).not.toHaveBeenCalled()
  })

  it('opens a linked card past the preview with the list shown in full', () => {
    const many = { ...wipAge, samples: Array.from({ length: 8 }, (_, i) => sample(`m${i}`, 20 - i)) } as unknown as FlowWipAge
    const linked = resolveDrillLink({ column: 'build', card: 'm7' }, { ...data, wipAge: many })!
    render(<Host pick={linked} />)
    expect(screen.queryByRole('button', { name: /Show \d+ more/ })).toBeNull()
    expect(screen.getByRole('region', { name: 'm7 details' })).toBeInTheDocument()
  })

  it('copies the link from a column drawer only, and says so', async () => {
    const onCopyLink = vi.fn(() => Promise.resolve())
    const { unmount } = render(<Host pick={buildColumnSelection('build', data)} onCopyLink={onCopyLink} />)
    await userEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    expect(onCopyLink).toHaveBeenCalled()
    expect(await screen.findByText('Link copied')).toBeInTheDocument()
    unmount()
    const failing = () => Promise.reject(new Error('denied'))
    const { unmount: unmount2 } = render(<Host pick={buildColumnSelection('build', data)} onCopyLink={failing} />)
    await userEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    expect(await screen.findByText('Could not copy the link')).toBeInTheDocument()
    unmount2()
    // A handler that throws before it returns a promise (no clipboard at all) is a failed copy too.
    const throwing = () => { throw new TypeError("Cannot read properties of undefined (reading 'writeText')") }
    const { unmount: unmount3 } = render(<Host pick={buildColumnSelection('build', data)} onCopyLink={throwing} />)
    await userEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    expect(await screen.findByText('Could not copy the link')).toBeInTheDocument()
    unmount3()
    render(<Host pick={{ kind: 'card', uid: 'c1', facts: [] }} onCopyLink={onCopyLink} />)
    expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull()
  })
})
