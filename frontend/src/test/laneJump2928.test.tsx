import { describe, it, expect, vi } from 'vitest'
import { render, screen, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import LaneJumpPicker from '../components/Board/LaneJumpPicker'
import {
  adjacentLaneId, filterLaneEntries, laneCountWords, laneEdgeAnnouncement, laneJumpAnnouncement, laneStatusCounts, type LaneJumpEntry,
} from '../utils/laneJump'
import { staleCountsByColumn } from '../utils/columnStaleCount'
import { showChipCounts } from '../utils/showChips'
import type { Card } from '../types'

// #2928 — Go to lane: the pure helpers and the picker. Scrolling, focus on the band and J / K run in
// a real browser (e2e/lane-jump-2928.spec.ts); jsdom cannot lay out the sticky bands.

const entry = (id: number, name: string, o: Partial<LaneJumpEntry> = {}): LaneJumpEntry =>
  ({ id, name, overdue: 0, stale: 0, noMatch: false, collapsed: false, ...o })
const ENTRIES = [
  entry(1, 'Backend', { overdue: 3, stale: 1 }),
  entry(2, 'Frontend', { collapsed: true }),
  entry(3, 'Ops', { noMatch: true, overdue: 2 }),
]

describe('laneJump helpers (#2928)', () => {
  it('counts every overdue and every stale card, ignoring done columns and archived cards (#3708)', () => {
    const card = (o: Partial<Card>) => ({ id: 1, column: 1, due_date: null, is_stale: false, last_moved_at: null, ...o }) as Card
    const cols = [{ id: 1, is_done: false }, { id: 2, is_done: true }]
    expect(laneStatusCounts([
      card({ due_date: '2020-01-01', is_stale: true }), // counted under both
      card({ is_stale: true }),
      card({ column: 2, is_stale: true }), // done column: neither
      card({}),
      card({ due_date: '2020-01-01', is_stale: true, archived_at: '2026-01-01T00:00:00Z' }), // archived: neither
    ], cols)).toEqual({ overdue: 1, stale: 2 })
    expect(laneStatusCounts([], cols)).toEqual({ overdue: 0, stale: 0 })
  })

  it('lane stale counts add up to the column headers and the Stale chip (#3708)', () => {
    const card = (id: number, o: Partial<Card>) => ({ id, column: 1, swimlane: 1, due_date: null, is_stale: true, archived_at: null, last_moved_at: null, ...o }) as Card
    const cols = [{ id: 1, is_done: false }, { id: 2, is_done: true }]
    const cards = [
      card(1, { due_date: '2020-01-01' }), card(2, {}), card(3, { swimlane: 2, due_date: '2020-01-01' }),
      card(4, { swimlane: 2, column: 2 }), card(5, { swimlane: 2, is_stale: false }),
    ]
    const lanes = [1, 2].map((lane) => laneStatusCounts(cards.filter((c) => c.swimlane === lane), cols).stale)
    expect(lanes).toEqual([2, 1])
    const headers = [...staleCountsByColumn(cards, cols, null).values()].reduce((n, c) => n + c.total, 0)
    expect(headers).toBe(3)
    expect(showChipCounts(cards, cols).stale).toBe(3)
  })

  it('filters by a case-insensitive substring and keeps every lane for an empty query', () => {
    expect(filterLaneEntries(ENTRIES, '').map((e) => e.id)).toEqual([1, 2, 3])
    expect(filterLaneEntries(ENTRIES, '  END ').map((e) => e.id)).toEqual([1, 2])
    expect(filterLaneEntries(ENTRIES, 'zzz')).toEqual([])
  })

  it('words the counts and the announcement, leaving zero counts out', () => {
    expect(laneCountWords(ENTRIES[0])).toBe('3 overdue, 1 stale')
    expect(laneCountWords(entry(9, 'x', { stale: 2 }))).toBe('2 stale')
    expect(laneCountWords(entry(9, 'x'))).toBe('')
    expect(laneJumpAnnouncement(ENTRIES[0], 0, 52)).toBe('Lane Backend, 1 of 52, 3 overdue, 1 stale')
    expect(laneJumpAnnouncement(ENTRIES[1], 1, 3)).toBe('Lane Frontend, 2 of 3, collapsed')
    expect(laneJumpAnnouncement(ENTRIES[2], 2, 3)).toBe('Lane Ops, 3 of 3, no matching cards')
    expect(laneEdgeAnnouncement(1, 'Ops')).toBe('Already at the last lane, Ops')
    expect(laneEdgeAnnouncement(-1, 'Backend')).toBe('Already at the first lane, Backend')
  })

  it('steps through the drawn order and stops at the ends', () => {
    const order = [7, 3, 9]
    expect(adjacentLaneId(order, 3, 1)).toEqual({ id: 9, atEdge: false })
    expect(adjacentLaneId(order, 3, -1)).toEqual({ id: 7, atEdge: false })
    expect(adjacentLaneId(order, 9, 1)).toEqual({ id: 9, atEdge: true })
    expect(adjacentLaneId(order, 7, -1)).toEqual({ id: 7, atEdge: true })
    expect(adjacentLaneId(order, null, 1)).toEqual({ id: 7, atEdge: false })
    expect(adjacentLaneId(order, 42, -1)).toEqual({ id: 9, atEdge: false })
    expect(adjacentLaneId([], 1, 1)).toEqual({ id: null, atEdge: true })
  })
})

function renderPicker(props: Partial<Parameters<typeof LaneJumpPicker>[0]> = {}) {
  const onJump = vi.fn()
  const utils = render(<LaneJumpPicker entries={ENTRIES} hiddenCount={0} currentLaneId={() => 2} onJump={onJump} {...props} />)
  return { onJump, ...utils }
}

describe('LaneJumpPicker (#2928)', () => {
  it('finds one lane among 45 and jumps to it (#2714)', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 45 }, (_, i) => entry(i + 1, `Lane ${String(i + 1).padStart(2, '0')}`, { collapsed: true }))
    const { onJump } = renderPicker({ entries: many, currentLaneId: () => 1 })
    await user.click(screen.getByRole('button', { name: 'Go to lane' }))
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(45)
    await user.type(screen.getByRole('combobox'), 'lane 43')
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(1)
    await user.keyboard('{Enter}')
    expect(onJump).toHaveBeenCalledWith(43)
  })

  it('keyboard focus shows the shared tooltip with the J / K hint, and there is no native title (#3041)', async () => {
    renderPicker()
    const trigger = screen.getByRole('button', { name: 'Go to lane' })
    expect(trigger).not.toHaveAttribute('title')
    act(() => { trigger.focus() })
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent('Go to lane (J / K: next / previous lane)')
    expect(trigger).toHaveAttribute('aria-describedby', tip.id)
  })

  it('opens a non-modal dialog with the lanes in the given order, their counts and states as text', async () => {
    const user = userEvent.setup()
    renderPicker()
    const trigger = screen.getByRole('button', { name: 'Go to lane' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await user.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Go to lane' })
    expect(dialog).not.toHaveAttribute('aria-modal')
    expect(dialog).toHaveAttribute('data-shortcut-scope', 'popover')
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const input = within(dialog).getByRole('combobox', { name: 'Find a lane' })
    expect(input).toHaveFocus()
    const options = within(dialog).getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual([
      'Backend, 3 overdue, 1 stale',
      'Frontend, Collapsed, Current',
      'Ops, No matching cards',
    ])
    // The current lane is selected and active on open.
    expect(options[1]).toHaveAttribute('aria-selected', 'true')
    expect(input).toHaveAttribute('aria-activedescendant', options[1].id)
    expect(screen.queryByTestId('lane-jump-hidden')).not.toBeInTheDocument()
  })

  it('type to filter, arrows move, Enter jumps and closes without refocusing the trigger', async () => {
    const user = userEvent.setup()
    const { onJump } = renderPicker()
    await user.click(screen.getByRole('button', { name: 'Go to lane' }))
    const input = screen.getByRole('combobox', { name: 'Find a lane' })
    await user.type(input, 'end')
    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(2)
    expect(input).toHaveAttribute('aria-activedescendant', options[1].id)
    await user.keyboard('{ArrowUp}')
    expect(input).toHaveAttribute('aria-activedescendant', options[0].id)
    await user.keyboard('{End}')
    expect(input).toHaveAttribute('aria-activedescendant', options[1].id)
    await user.keyboard('{Home}{Enter}')
    expect(onJump).toHaveBeenCalledWith(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Go to lane' })).not.toHaveFocus()
  })

  it('says when no lane matches, and Enter then does nothing', async () => {
    const user = userEvent.setup()
    const { onJump } = renderPicker()
    await user.click(screen.getByRole('button', { name: 'Go to lane' }))
    await user.type(screen.getByRole('combobox'), 'zzz')
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    expect(screen.getByText('No lane named “zzz”.')).toBeInTheDocument()
    await user.keyboard('{ArrowDown}{Enter}')
    expect(onJump).not.toHaveBeenCalled()
  })

  it('click a lane to jump; Escape closes and returns focus to the trigger', async () => {
    const user = userEvent.setup()
    const { onJump } = renderPicker({ currentLaneId: () => null })
    const trigger = screen.getByRole('button', { name: 'Go to lane' })
    await user.click(trigger)
    // With no current lane, the first lane is active and none is selected.
    const options = screen.getAllByRole('option')
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-activedescendant', options[0].id)
    expect(options.every((o) => o.getAttribute('aria-selected') === 'false')).toBe(true)
    await user.click(screen.getByRole('option', { name: /^Ops/ }))
    expect(onJump).toHaveBeenCalledWith(3)
    await user.click(trigger)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('an outside pointerdown or Tab closes it; hidden lanes are counted, not listed', async () => {
    const user = userEvent.setup()
    renderPicker({ hiddenCount: 2 })
    await user.click(screen.getByRole('button', { name: 'Go to lane' }))
    expect(screen.getByTestId('lane-jump-hidden')).toHaveTextContent("2 lanes hidden by View or lane filters aren't listed.")
    await act(async () => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const trigger = screen.getByRole('button', { name: 'Go to lane' })
    await user.click(trigger)
    // Tab hands focus back to the trigger before moving on, so it never falls off the end of <body>.
    const focusSpy = vi.spyOn(trigger, 'focus')
    await user.keyboard('{Tab}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(focusSpy).toHaveBeenCalled()
  })

  it('the trigger toggles; one hidden lane reads in the singular', async () => {
    const user = userEvent.setup()
    renderPicker({ hiddenCount: 1 })
    const trigger = screen.getByRole('button', { name: 'Go to lane' })
    await user.click(trigger)
    expect(screen.getByTestId('lane-jump-hidden')).toHaveTextContent("1 lane hidden by View or lane filters isn't listed.")
    await user.click(trigger)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('on a phone it is a modal sheet over a backdrop; tapping the backdrop closes it', async () => {
    const user = userEvent.setup()
    renderPicker({ phone: true })
    const trigger = screen.getByRole('button', { name: 'Go to lane' })
    expect(trigger.className).toContain('h-11')
    await user.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Go to lane' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    await user.click(dialog.previousElementSibling as HTMLElement)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
  it('measures the current lane once, on open: typing and hovering never re-measure (#2928)', async () => {
    const user = userEvent.setup()
    const currentLaneId = vi.fn(() => 2)
    renderPicker({ currentLaneId })
    await user.click(screen.getByRole('button', { name: 'Go to lane' }))
    expect(currentLaneId).toHaveBeenCalledTimes(1)
    await user.type(screen.getByRole('combobox', { name: 'Find a lane' }), 'end')
    await user.hover(screen.getByRole('option', { name: /Backend/ }))
    await user.keyboard('{ArrowDown}')
    expect(currentLaneId).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('option', { name: /Backend/ })).toBeInTheDocument()
  })

  it('names "Hide lanes with no matching cards" in the footer only when that setting hides lanes', async () => {
    const user = userEvent.setup()
    renderPicker({ hiddenCount: 1, hideUnmatched: true })
    await user.click(screen.getByRole('button', { name: 'Go to lane' }))
    expect(screen.getByTestId('lane-jump-hidden')).toHaveTextContent("1 lane hidden by View, lane filters or Hide lanes with no matching cards isn't listed.")
  })

  it('stays cheap with 1,000 lanes: filtering renders only the matches, and opening is fast', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 1000 }, (_, i) => entry(i + 1, `Lane ${i + 1}`))
    renderPicker({ entries: many, currentLaneId: () => 500 })
    const t0 = performance.now()
    await user.click(screen.getByRole('button', { name: 'Go to lane' }))
    // Time the open itself; the 1,000-node role query below is slow in jsdom on a loaded runner and is not what the budget is about.
    const opened = performance.now() - t0
    expect(screen.getAllByRole('option')).toHaveLength(1000)
    expect(opened).toBeLessThan(3000)
    await user.type(screen.getByRole('combobox', { name: 'Find a lane' }), 'Lane 99')
    // Lane 99, 990-999
    expect(screen.getAllByRole('option')).toHaveLength(11)
  })
})
