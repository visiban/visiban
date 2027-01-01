/**
 * #2926 — board chrome phase 1: the one toolbar row. Unit tests for the count text
 * helper (incl. #1075 absent inputs), the toolbar chips, count/Clear, Collapse all,
 * the Lanes control's toolbar variant and the width hook that picks the chips' line.
 */
import { describe, expect, it, vi, afterEach } from 'vitest'
import { act, render, renderHook, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import type { Swimlane, SwimlaneCustomFieldDefinition } from '../types'
import { BoardCountStatus, ToolbarShowChips } from '../components/Board/ShowChips'
import LaneOrderControl from '../components/Board/LaneOrderControl'
import { laneOrderToolbarLabel } from '../utils/laneSort'
import { columnStatSentence, columnTooltipDetail, columnTooltipLines } from '../utils/columnTooltip'
import { useLaneSort } from '../hooks/useLaneSort'
import { useMinWidth } from '../hooks/useMinWidth'
import { BOARD_TOOLBAR_WIDE_PX, TOOLBAR_SHOW_CHIP_ORDER, boardCountText, showChipAnnouncement, type ShowChipActive, type ShowChipFilter, type ShowChipKey } from '../utils/showChips'

const counts: Record<ShowChipKey, number> = { all: 114, overdue: 7, stale: 1, due_soon: 0 }

describe('boardCountText (#2926)', () => {
  it('no chip: whole board cards and lanes, singular and zero forms, no Clear', () => {
    expect(boardCountText({ active: 'all', total: 114, lanes: 6, drawn: 3 })).toEqual({ text: '114 cards · 6 lanes', clearable: false })
    expect(boardCountText({ active: 'all', total: 1, lanes: 1 })).toEqual({ text: '1 card · 1 lane', clearable: false })
    expect(boardCountText({ active: 'all', total: 0, lanes: 0 })).toEqual({ text: '0 cards · 0 lanes', clearable: false })
  })
  it('chip on: Showing X of N with Clear, including zero matches', () => {
    expect(boardCountText({ active: 'overdue', drawn: 43, total: 114, lanes: 6 })).toEqual({ text: 'Showing 43 of 114', clearable: true })
    expect(boardCountText({ active: 'stale', drawn: 0, total: 114, lanes: 6 })).toEqual({ text: 'Showing 0 of 114', clearable: true })
  })
  it('#1075 — absent inputs never render a number', () => {
    expect(boardCountText({ active: 'all', total: undefined, lanes: 6 })).toEqual({ text: '', clearable: false })
    expect(boardCountText({ active: 'all', total: 5, lanes: null })).toEqual({ text: '', clearable: false })
    expect(boardCountText({ active: null, total: 5, lanes: 2 })).toEqual({ text: '5 cards · 2 lanes', clearable: false })
    // A chip with no drawn count: Clear, but never "Showing 0 of N".
    expect(boardCountText({ active: 'overdue', drawn: null, total: 114, lanes: 6 })).toEqual({ text: '', clearable: true })
    expect(boardCountText({ active: 'overdue', drawn: 3, total: undefined })).toEqual({ text: '', clearable: true })
    // #2934: a set of chips reads like one chip; an empty set is no chip
    expect(boardCountText({ active: ['overdue', 'stale'], drawn: 9, total: 114, lanes: 6 })).toEqual({ text: 'Showing 9 of 114', clearable: true })
    expect(boardCountText({ active: ['overdue', 'stale', 'due_soon'], drawn: 0, total: 114, lanes: 6 })).toEqual({ text: 'Showing 0 of 114', clearable: true })
    expect(boardCountText({ active: [], drawn: 9, total: 114, lanes: 6 })).toEqual({ text: '114 cards · 6 lanes', clearable: false })
    expect(boardCountText({ active: ['stale', 'due_soon'], drawn: null, total: 114, lanes: 6 })).toEqual({ text: '', clearable: true })
  })
  it('announcement text, empty when an input is absent', () => {
    expect(showChipAnnouncement('overdue', 43, 114)).toBe('Showing 43 of 114 cards, overdue')
    expect(showChipAnnouncement('due_soon', 1, 1)).toBe('Showing 1 of 1 card, due soon')
    expect(showChipAnnouncement('all', null, 114)).toBe('Showing all 114 cards')
    expect(showChipAnnouncement('all', null, null)).toBe('')
    expect(showChipAnnouncement('stale', null, 114)).toBe('')
    // #2934: several chips, named in toolbar order whatever order they came in
    expect(showChipAnnouncement(['stale', 'overdue'], 9, 114)).toBe('Showing 9 of 114 cards, overdue or stale')
    expect(showChipAnnouncement(['due_soon', 'stale', 'overdue'], 12, 114)).toBe('Showing 12 of 114 cards, overdue, stale or due soon')
    expect(showChipAnnouncement([], null, 114)).toBe('Showing all 114 cards')
    expect(showChipAnnouncement(['overdue', 'stale'], null, 114)).toBe('')
  })
  it('the toolbar draws no All cards chip and the wide breakpoint is one constant', () => {
    expect(TOOLBAR_SHOW_CHIP_ORDER).toEqual(['overdue', 'stale', 'due_soon'])
    expect(BOARD_TOOLBAR_WIDE_PX).toBe(1280)
  })
})

function ChipsHarness({ initial = 'all' as ShowChipActive, drawn = 7 as number | null, total = 114 as number | null }) {
  const [active, setActive] = useState<ShowChipActive>(initial)
  return (
    <>
      <ToolbarShowChips active={active} counts={counts} onChange={(next: ShowChipFilter[]) => setActive(next)} />
      <BoardCountStatus active={active} drawn={drawn} total={total} laneCount={6} onClear={() => setActive([])} />
    </>
  )
}

describe('ToolbarShowChips + BoardCountStatus (#2926)', () => {
  it('clicking a chip turns it on, clicking it again turns it off and keeps focus', async () => {
    const user = userEvent.setup()
    render(<ChipsHarness />)
    const group = screen.getByRole('group', { name: 'Quick filters' })
    expect(within(group).getAllByRole('button')).toHaveLength(3)
    const overdue = screen.getByRole('button', { name: 'Overdue, 7 cards' })
    expect(screen.getByRole('button', { name: 'Stale, 1 card' })).toBeInTheDocument()
    expect(screen.getByTestId('board-count')).toHaveTextContent('114 cards · 6 lanes')
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('')
    await user.click(overdue)
    expect(overdue).toHaveAttribute('aria-pressed', 'true')
    expect(overdue.className).toContain('font-semibold')
    expect(screen.getByTestId('board-count')).toHaveTextContent('Showing 7 of 114')
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('Showing 7 of 114 cards, overdue')
    await user.click(overdue)
    expect(overdue).toHaveAttribute('aria-pressed', 'false')
    expect(overdue).toHaveFocus()
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('Showing all 114 cards')
  })

  it('multi-select (#2934): a second chip stays on with the first, and the announcement names both', async () => {
    const user = userEvent.setup()
    render(<ChipsHarness />)
    const overdue = screen.getByRole('button', { name: 'Overdue, 7 cards' })
    const stale = screen.getByRole('button', { name: 'Stale, 1 card' })
    const dueSoon = screen.getByRole('button', { name: /^Due soon/ })
    await user.click(overdue)
    await user.click(stale)
    expect(overdue).toHaveAttribute('aria-pressed', 'true')
    expect(stale).toHaveAttribute('aria-pressed', 'true')
    expect(dueSoon).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('board-count')).toHaveTextContent('Showing 7 of 114')
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('Showing 7 of 114 cards, overdue or stale')
    await user.click(dueSoon)
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('Showing 7 of 114 cards, overdue, stale or due soon')
    await user.click(overdue)
    expect(overdue).toHaveAttribute('aria-pressed', 'false')
    expect(stale).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('Showing 7 of 114 cards, stale or due soon')
    expect(screen.getByTestId('show-chips-clear')).toBeInTheDocument()
  })

  it('Clear with several chips on turns them all off and focuses the first that was on (#2934)', async () => {
    const user = userEvent.setup()
    render(<ChipsHarness initial={['due_soon', 'stale']} />)
    expect(screen.getByRole('button', { name: /^Stale/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /^Due soon/ })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Clear quick filters, show all 114 cards' }))
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    for (const b of within(screen.getByRole('group', { name: 'Quick filters' })).getAllByRole('button')) expect(b).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: /^Stale/ })).toHaveFocus()
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('Showing all 114 cards')
  })

  it('a new list with the same chips is not a change: no re-announcement (#2934)', () => {
    const { rerender } = render(<BoardCountStatus active={['overdue']} drawn={3} total={10} laneCount={2} onClear={() => {}} />)
    rerender(<BoardCountStatus active={['overdue']} drawn={4} total={11} laneCount={2} onClear={() => {}} />)
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('')
    rerender(<BoardCountStatus active={['overdue', 'stale']} drawn={5} total={11} laneCount={2} onClear={() => {}} />)
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('Showing 5 of 11 cards, overdue or stale')
  })

  it('Clear resets the chip and returns focus to the chip that was on', async () => {
    const user = userEvent.setup()
    render(<ChipsHarness initial="stale" />)
    await user.click(screen.getByRole('button', { name: 'Clear quick filters, show all 114 cards' }))
    expect(screen.queryByTestId('show-chips-clear')).not.toBeInTheDocument()
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(screen.getByRole('button', { name: /^Stale/ })).toHaveFocus()
  })

  it('announces on a chip change only, never on a data change', () => {
    const { rerender } = render(<BoardCountStatus active="overdue" drawn={3} total={10} laneCount={2} onClear={() => {}} />)
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('')
    rerender(<BoardCountStatus active="overdue" drawn={4} total={11} laneCount={2} onClear={() => {}} />)
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('')
    expect(screen.getByTestId('board-count')).toHaveTextContent('Showing 4 of 11')
  })

  it('#1075 — absent counts: no text, a bare Clear name, the live region still mounted', () => {
    render(<BoardCountStatus active="overdue" drawn={null} total={null} laneCount={null} onClear={() => {}} />)
    expect(screen.queryByTestId('board-count')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Clear quick filters' })).toBeInTheDocument()
    expect(screen.getByTestId('show-chip-status')).toBeInTheDocument()
  })

  it('#1075 — zero cards: "0 cards · 0 lanes", no Clear', () => {
    render(<BoardCountStatus active="all" drawn={null} total={0} laneCount={0} onClear={() => {}} />)
    expect(screen.getByTestId('board-count')).toHaveTextContent('0 cards · 0 lanes')
    expect(screen.queryByTestId('show-chips-clear')).not.toBeInTheDocument()
  })
})

const lane = (id: number, name: string, extra: Partial<Swimlane> = {}): Swimlane =>
  ({ id, name, position: id, custom_field_values: [], wip_limit: null, limit_column_ids: null, effective_health_status: null, ...extra }) as Swimlane
const lanes = [lane(1, 'Alpha', { custom_field_values: [{ field_definition: 7, value: 'Low' }] }), lane(2, 'Bravo', { custom_field_values: [{ field_definition: 7, value: 'Critical' }] })]
const defs = [{ id: 7, name: 'Priority', field_type: 'dropdown', choices: ['Critical', 'High', 'Low'], is_admin_only: false }] as SwimlaneCustomFieldDefinition[]

function LanesHarness({ notice }: { notice?: boolean }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const state = useLaneSort({ swimlanes: lanes, laneFieldDefs: defs, cardFieldDefs: [], isAdmin: false, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams })
  return (
    <>
      <LaneOrderControl variant="toolbar" statusHost={host} state={state} lanes={lanes} isAdmin={false}
        filterNotice={notice ? { text: '1 lane stopped matching', onEdit: () => {}, onDismiss: () => {} } : null} />
      <div ref={setHost} data-testid="host" />
    </>
  )
}

describe('LaneOrderControl toolbar variant (#2926)', () => {
  it('label names who sees the order', () => {
    expect(laneOrderToolbarLabel('Lanes: Board order', false)).toBe('Lanes (shared): Board order')
    expect(laneOrderToolbarLabel('Lanes: Sorted by Priority ↓', true)).toBe('Lanes (only you): Sorted by Priority ↓')
  })

  it('board order: shared label, the warning opens the menu, and no status line of its own (#2711)', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/b/1']}><LanesHarness /></MemoryRouter>)
    const trigger = screen.getByRole('button', { name: 'Lanes (shared): Board order, everyone on this board sees this order. Change lane order' })
    expect(trigger).toHaveTextContent('Lanes (shared): Board order')
    expect(screen.getByTestId('host')).toBeEmptyDOMElement()
    expect(screen.queryByText('Everyone sees this order.')).not.toBeInTheDocument()
    await user.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Lane order' })
    expect(dialog).toHaveAccessibleDescription('Everyone on this board sees this order.')
    // A personal sort: the label says so. The line under the toolbar is BoardView's "Your view" (#2711), not this control's.
    await user.click(within(dialog).getByRole('radio', { name: 'Priority' }))
    expect(within(dialog).getByText('Only you see this sort. It is not saved as the board order.')).toBeInTheDocument()
    const personal = screen.getByRole('button', { name: /^Lanes \(only you\): Sorted by Priority, Critical to Low\..*not saved as board order\. Change lane order$/ })
    expect(personal).toHaveTextContent('Lanes (only you): Sorted by Priority ↓')
    expect(screen.getByTestId('host')).toBeEmptyDOMElement()
  })

  it('a lane-filter notice renders into the status host', () => {
    render(<MemoryRouter initialEntries={['/b/1']}><LanesHarness notice /></MemoryRouter>)
    expect(within(screen.getByTestId('host')).getByText('1 lane stopped matching')).toBeInTheDocument()
    expect(within(screen.getByTestId('host')).getByRole('button', { name: 'Edit lane filters' })).toBeInTheDocument()
  })
})

describe('useMinWidth (#2926)', () => {
  const orig = window.matchMedia
  afterEach(() => { window.matchMedia = orig })
  it('follows the media query and its change events', () => {
    let listener: (() => void) | null = null
    const mq = { matches: false, addEventListener: (_: string, l: () => void) => { listener = l }, removeEventListener: vi.fn() }
    window.matchMedia = vi.fn().mockReturnValue(mq) as unknown as typeof window.matchMedia
    const { result, unmount } = renderHook(() => useMinWidth(1280))
    expect(window.matchMedia).toHaveBeenCalledWith('(min-width: 1280px)')
    expect(result.current).toBe(false)
    mq.matches = true
    act(() => listener?.())
    expect(result.current).toBe(true)
    unmount()
    expect(mq.removeEventListener).toHaveBeenCalled()
  })
})

describe('columnTooltipDetail sentence breaks', () => {
  const stats = { name: 'Review', cardCount: 2, wipLimit: null, totalWeight: 0, weightLimit: null, entryText: 'Entry: Warn', entryUnmet: 2 }

  it('gives the "select the marker" cue its own sentence, with the same joined text', () => {
    expect(columnTooltipDetail({ ...stats, entryShowable: true }).at(-1)).toEqual({ kind: 'alert', sentences: ["2 cards don't meet them.", 'Select the marker to show them'] })
    expect(columnTooltipLines({ ...stats, entryShowable: true }).at(-1)).toBe("2 cards don't meet them. Select the marker to show them")
  })
})

describe('columnTooltipLines / columnStatSentence (#2926)', () => {
  const base = { name: 'Review', cardCount: 13, wipLimit: 23, totalWeight: 45, weightLimit: 81 }
  it('lists everything the one-line header abbreviates', () => {
    expect(columnTooltipLines(base)).toEqual(['Review', '13 of 23 cards (WIP limit 23)', 'Weight 45 of 81 (total card weight, set per card in card details)'])
    expect(columnStatSentence(base)).toBe('13 of 23 cards, weight 45 of 81')
  })
  it('no limits: the bare count, singular for one', () => {
    expect(columnTooltipLines({ ...base, cardCount: 1, wipLimit: null, weightLimit: null })).toEqual(['Review', '1 card'])
    expect(columnStatSentence({ ...base, cardCount: 0, wipLimit: 0, weightLimit: null })).toBe('0 cards')
  })
  it('over WIP, hard WIP, over weight and unmet entry requirements', () => {
    const over = { ...base, cardCount: 8, wipLimit: 6, totalWeight: 91 }
    expect(columnTooltipLines(over)).toEqual(['Review', '8 of 6 cards (WIP limit 6)', 'Weight 91 of 81 (total card weight, set per card in card details)', 'Over WIP limit', 'Over weight budget'])
    expect(columnTooltipLines({ ...over, hardWip: true })).toContain('WIP hard limit, no override possible')
    expect(columnStatSentence({ ...over, hardWip: true })).toBe('8 of 6 cards, weight 91 of 81, over hard WIP limit, over weight budget')
    const entry = { ...base, entryText: 'Entry: Block', entryUnmet: 1 }
    expect(columnTooltipLines(entry).slice(-2)).toEqual(['Entry: Block', "1 card doesn't meet them"])
    expect(columnStatSentence(entry)).toBe("13 of 23 cards, weight 45 of 81, 1 card doesn't meet entry requirements")
    // Plural agreement: "doesn't" for one card, "don't" for more.
    const entry3 = { ...entry, entryUnmet: 3 }
    expect(columnTooltipLines(entry3).slice(-1)).toEqual(["3 cards don't meet them"])
    expect(columnStatSentence(entry3)).toBe("13 of 23 cards, weight 45 of 81, 3 cards don't meet entry requirements")
  })
  it('#3260 — says what sub-columns and checks are only where the column has them, never in the sentence', () => {
    const subs = 'Sub-columns are steps inside this column, from left to right.'
    const checks = 'Checks are things every card here needs settled. Each one is open, done, or not applicable.'
    expect(columnTooltipLines({ ...base, showsSubColumns: true, hasChecks: true }).slice(-2)).toEqual([subs, checks])
    expect(columnTooltipLines({ ...base, showsSubColumns: true })).not.toContain(checks)
    expect(columnTooltipLines({ ...base, hasChecks: true })).not.toContain(subs)
    expect(columnTooltipLines({ ...base, showsSubColumns: false, hasChecks: false })).toEqual(columnTooltipLines(base))
    expect(columnStatSentence({ ...base, showsSubColumns: true, hasChecks: true })).toBe(columnStatSentence(base))
  })
  it('#1075 — no entry text: unmet is ignored', () => {
    expect(columnTooltipLines({ ...base, entryText: null, entryUnmet: 4 })).toHaveLength(3)
    expect(columnStatSentence({ ...base, entryUnmet: 4 })).toBe('13 of 23 cards, weight 45 of 81')
  })
})
