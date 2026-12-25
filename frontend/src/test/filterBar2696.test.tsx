import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterBar, { EMPTY_FILTER, countActiveFilters } from '../components/Board/FilterBar'
import FilterPanel, { type FilterPanelRequest } from '../components/Board/FilterPanel'
import { BoardNoMatchState } from '../components/Board/BoardStates'
import { chipFieldName, chipRowId } from '../components/Board/filterChips'
import { fitCount } from '../utils/chipOverflow'
import { useFilterUndo, FILTERS_UNDO_KEY } from '../hooks/useFilterUndo'
import type { FilterState } from '../components/Board/FilterBar'
import type { BoardFull, User } from '../types'

const mk = (id: number, name: string): User => ({
  id, username: name, email: `${name}@example.com`, first_name: name, last_name: '', avatar_url: '', display_name: name,
  is_site_admin: false, must_change_password: false, must_change_username: false,
})
const jane = mk(1, 'Jane')

function board(labelCount = 6): BoardFull {
  return {
    id: 7, uid: 'b7', name: 'B', columns: [], swimlanes: [],
    cards: [{ id: 1, title: 'C1', description: '', priority: 'medium', assignee: jane, labels: [], custom_field_values: [], blocked_by: [] }],
    labels: Array.from({ length: labelCount }, (_, i) => ({ id: 100 + i, uid: `l${i}`, name: `Bug ${i + 1}`, color: '#EF4444' })),
    members: [{ id: 1, user: jane, role: 'admin', is_moderator: false, joined_at: '' }],
    current_user_role: 'admin', custom_field_definitions: [], swimlane_custom_field_definitions: [],
  } as unknown as BoardFull
}
const labelFilter = (n: number): FilterState => ({ ...EMPTY_FILTER, labelIds: Array.from({ length: n }, (_, i) => 100 + i) })

/** jsdom has no layout: give every element a width so the one-line fit has something to measure. */
function stubWidths(chip: number, line: number) {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(chip)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(line)
}
afterEach(() => { vi.restoreAllMocks() })

describe('one-line chip row with +N more (#2696)', () => {
  it('shows the chips that fit and collapses the rest into "+N more"', () => {
    stubWidths(100, 350)
    render(<FilterBar board={board()} filters={labelFilter(6)} onChange={vi.fn()} onEditChip={vi.fn()} />)
    const group = screen.getByRole('group', { name: 'Active filters' })
    expect(group.className).toContain('flex-nowrap')
    expect(within(group).getAllByRole('button', { name: /Enter to edit/ })).toHaveLength(2)
    expect(within(group).getByRole('button', { name: '4 more active filters. Open the filter panel.' })).toHaveTextContent('+4 more')
  })

  it('shows every chip and no "+N more" when they fit', () => {
    stubWidths(40, 600)
    render(<FilterBar board={board()} filters={labelFilter(3)} onChange={vi.fn()} onEditChip={vi.fn()} />)
    expect(screen.getAllByRole('button', { name: /Enter to edit/ })).toHaveLength(3)
    expect(screen.queryByText(/more$/)).not.toBeInTheDocument()
  })

  it('"+N more" asks for the first row the bar does not show', async () => {
    stubWidths(100, 350)
    const onShowMore = vi.fn()
    const f: FilterState = { ...labelFilter(3), priorities: ['high'] }
    render(<FilterBar board={board()} filters={f} onChange={vi.fn()} onShowMoreChips={onShowMore} />)
    // Labels fill the line; Priority is the first row with nothing shown.
    const more = screen.getByRole('button', { name: /more active filter/ })
    await userEvent.setup().click(more)
    expect(onShowMore).toHaveBeenCalledWith('priority', more)
  })

  it('re-fits when the line is resized, and not for a resize that leaves its width unchanged', () => {
    stubWidths(100, 350)
    let fire: () => void = () => {}
    let width = 350
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { fire = cb } observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    render(<FilterBar board={board()} filters={labelFilter(6)} onChange={vi.fn()} onEditChip={vi.fn()} />)
    expect(screen.getAllByRole('button', { name: /Enter to edit/ })).toHaveLength(2)
    act(() => fire())
    expect(screen.getAllByRole('button', { name: /Enter to edit/ })).toHaveLength(2)
    width = 700
    act(() => fire())
    expect(screen.getAllByRole('button', { name: /Enter to edit/ })).toHaveLength(6)
    expect(screen.queryByText(/more$/)).not.toBeInTheDocument()
    vi.unstubAllGlobals()
  })

  it('fitCount: all fit, none fit, an unmeasured line shows everything', () => {
    expect(fitCount([50, 50], 200, 6, 80)).toBe(2)
    expect(fitCount([50, 50, 50], 150, 6, 80)).toBe(1)
    expect(fitCount([300, 300], 100, 6, 80)).toBe(0)
    expect(fitCount([50, 50], 0, 6, 80)).toBe(2)
    expect(fitCount([], 100, 6, 80)).toBe(0)
  })
})

describe('chip cap and tooltip (#2696)', () => {
  it('caps a chip at 220px and carries the full text in a tooltip on focus', async () => {
    const long = 'Customer escalation that is far too long to show in a single chip on the bar'
    const b = board(1)
    b.labels[0].name = long
    render(<FilterBar board={b} filters={labelFilter(1)} onChange={vi.fn()} onEditChip={vi.fn()} />)
    const chip = screen.getByRole('button', { name: new RegExp(`^Label: ${long}`) })
    expect(chip.style.maxWidth).toBe('220px')
    expect(chip.querySelector('.truncate')).toBeInTheDocument()
    act(() => chip.focus())
    expect(await screen.findByRole('tooltip')).toHaveTextContent(long)
  })
})

// The chip's × is an aria-hidden mouse and touch affordance inside the one chip button (#2839).
const removeX = () => screen.getByRole('button', { name: 'Label: Bug 1. Enter to edit, Delete to remove.' }).querySelector('[data-chip-remove]') as HTMLElement

describe('chip edited in place (#2696)', () => {
  it('is named "<Field>: <value>. Enter to edit, Delete to remove." with a × that removes', () => {
    render(<FilterBar board={board(2)} filters={labelFilter(1)} onChange={vi.fn()} onEditChip={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Label: Bug 1. Enter to edit, Delete to remove.' })).toBeInTheDocument()
    expect(removeX()).toHaveAttribute('aria-hidden', 'true')
  })

  it('click and Enter open that field in the panel; Delete and × remove without opening', async () => {
    const u = userEvent.setup()
    const onEdit = vi.fn()
    const onChange = vi.fn()
    render(<FilterBar board={board(2)} filters={labelFilter(1)} onChange={onChange} onEditChip={onEdit} />)
    const chip = screen.getByRole('button', { name: /Enter to edit/ })
    await u.click(chip)
    expect(onEdit).toHaveBeenLastCalledWith('label', chip, 'label:100')
    act(() => chip.focus())
    await u.keyboard('{Enter}')
    expect(onEdit).toHaveBeenCalledTimes(2)
    expect(onChange).not.toHaveBeenCalled()
    await u.keyboard('{Delete}')
    expect(onChange).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, labelIds: [] })
    onChange.mockClear()
    await u.click(removeX())
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onEdit).toHaveBeenCalledTimes(2)
  })

  it('removing a chip or Clear all goes through the undo callback with its message', async () => {
    const u = userEvent.setup()
    const undoable = vi.fn()
    const onChange = vi.fn()
    render(<FilterBar board={board(3)} filters={labelFilter(2)} onChange={onChange} onChangeUndoable={undoable} onEditChip={vi.fn()} />)
    await u.click(removeX())
    expect(undoable).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, labelIds: [101] }, 'Bug 1 removed')
    await u.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(undoable).toHaveBeenLastCalledWith(EMPTY_FILTER, '1 filter cleared')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('bar removal and undo paths are announced by the toast: they never pass announce:false', async () => {
    const u = userEvent.setup()
    const undoable = vi.fn()
    render(<FilterBar board={board(3)} filters={labelFilter(2)} onChange={vi.fn()} onChangeUndoable={undoable} onEditChip={vi.fn()} />)
    await u.click(removeX())
    await u.click(screen.getByRole('button', { name: 'Clear all' }))
    for (const call of undoable.mock.calls) expect(call).toHaveLength(2)
    const t = renderHook(() => useFilterUndo({ filters: labelFilter(2), setFilters: vi.fn(), activeFilterId: null, setActiveFilterId: vi.fn(), notify: undoable, dismiss: vi.fn() }))
    undoable.mockClear()
    act(() => t.result.current.changeWithUndo(EMPTY_FILTER, 'x'))
    act(() => { undoable.mock.calls[0][0].action.onAction() })
    // Neither the bar's toast nor the "Filters restored" outcome silences its announcement.
    expect(undoable.mock.calls[0][0].announce).toBeUndefined()
    expect(undoable.mock.calls[1][0]).not.toHaveProperty('announce')
  })

  it('the bar status never repeats the result count, which the Filters button owns once', () => {
    render(<FilterBar board={board(3)} filters={labelFilter(2)} onChange={vi.fn()} hiddenCount={4} onEditChip={vi.fn()} />)
    const status = screen.getAllByRole('status').find((n) => /hidden/.test(n.textContent ?? ''))!
    expect(status).toHaveTextContent('4 cards hidden')
    // The card count is spoken only; the visible bar text never repeats it (#2696).
    const spoken = status.querySelector('.sr-only')
    expect(spoken).toHaveTextContent('4 cards hidden')
    const visible = [...status.childNodes].filter((n) => n !== spoken).map((n) => n.textContent).join('')
    expect(visible).not.toMatch(/cards? hidden/)
    expect(status.textContent).not.toMatch(/ of \d+ cards/)
  })

  it('maps chips to panel rows and field names', () => {
    expect(chipRowId('label:100')).toBe('label')
    expect(chipRowId('cf:50:stale')).toBe('cf:50')
    expect(chipRowId('lane:3')).toBe('lanes')
    expect(chipRowId('blocked-only')).toBe('blocked')
    expect(chipRowId('due:overdue')).toBe('dueDate')
    expect(chipRowId('parent-lane')).toBe('parentLane')
    expect(chipFieldName('assignee:-1')).toBe('Assignee')
    expect(chipFieldName('cf:50')).toBe('')
    expect(chipFieldName('track:late')).toBe('Column checks')
  })
})

describe('Filters button count and panel hand-off (#2696)', () => {
  function Harness({ initial = EMPTY_FILTER, request = null, undoable, shown = false }: { initial?: FilterState; request?: FilterPanelRequest | null; undoable?: (n: FilterState, m: string, o: { announce: boolean }) => void; shown?: boolean }) {
    const [f, setF] = useState<FilterState>(initial)
    return (
      <>
        <button data-testid="chip">chip</button>
        <FilterPanel
          board={board()} filters={f} onChange={setF} activeCount={countActiveFilters(f)} icon={null}
          savedFilters={[]} activeFilterId={null} onLoadSaved={vi.fn()} filterBarShown={shown}
          onToggleFilterBar={vi.fn()} onOpenLaneFilters={vi.fn()} currentUserId={9}
          onChangeUndoable={undoable} request={request} resultCount={{ shown: 24, total: 61 }}
        />
      </>
    )
  }
  beforeEach(() => { localStorage.clear() })

  it('shows the count badge, "24 of 61 cards" and the accessible name whether the bar is shown or hidden', () => {
    const { rerender } = render(<Harness initial={{ ...labelFilter(2), priorities: ['high'] }} shown={false} />)
    const btn = screen.getByRole('button', { name: 'Filters, 2 active' })
    expect(btn).toBeInTheDocument()
    expect(screen.getByTestId('filters-count-badge')).toHaveTextContent('2')
    expect(screen.getByTestId('filters-count-badge').className).toContain('bg-button-primary')
    expect(screen.getByTestId('filters-count-badge').className).toContain('animate-badge-pop')
    expect(screen.getByTestId('filters-result-count')).toHaveTextContent('24 of 61 cards')
    rerender(<Harness initial={{ ...labelFilter(2), priorities: ['high'] }} shown />)
    expect(screen.getByTestId('filters-count-badge').className).not.toContain('animate-badge-pop')
    expect(screen.getByTestId('filters-result-count')).toBeInTheDocument()
  })

  it('shows no count with no filter active, and the tooltip names the F key', async () => {
    render(<Harness />)
    expect(screen.queryByTestId('filters-result-count')).not.toBeInTheDocument()
    expect(screen.queryByTestId('filters-count-badge')).not.toBeInTheDocument()
    fireEvent.mouseEnter(screen.getByRole('button', { name: 'Filters' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Filters (F shows the filter bar)')
  })

  it('a chip request opens the panel on that editor; Esc closes it and returns focus to the chip', async () => {
    const u = userEvent.setup()
    const chipBtn = document.createElement('button')
    document.body.appendChild(chipBtn)
    render(<Harness initial={labelFilter(1)} request={{ seq: 1, target: 'editor', rowId: 'label', returnTo: chipBtn }} />)
    const row = await screen.findByRole('button', { name: /^Label/ })
    expect(row).toHaveAttribute('aria-expanded', 'true')
    // Focus moved into the row editor, not left on the chip.
    expect(row.closest('li')!.querySelector('[data-fp-editor]')!.contains(document.activeElement)).toBe(true)
    await u.keyboard('{Escape}') // closes the editor
    await u.keyboard('{Escape}') // closes the panel
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(chipBtn).toHaveFocus()
    chipBtn.remove()
  })

  it('a "+N more" request opens the panel on the named Active row with Active unfolded', async () => {
    const f: FilterState = { ...labelFilter(1), priorities: ['high'] }
    render(<Harness initial={f} request={{ seq: 1, target: 'active', rowId: 'priority', returnTo: null }} />)
    const row = await screen.findByRole('button', { name: /^Priority/ })
    expect(row).toHaveFocus()
    expect(row).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('heading', { name: /Active/ })).toBeInTheDocument()
  })

  it('a "join" request (the Matching any chip, #3050) opens the panel on the pressed And/Or button', async () => {
    const f: FilterState = { ...labelFilter(1), priorities: ['high'], cardJoin: 'or' }
    render(<Harness initial={f} request={{ seq: 1, target: 'join', rowId: 'join', returnTo: null }} />)
    const group = await screen.findByRole('group', { name: 'Match filters with' })
    expect(within(group).getByRole('button', { name: 'Or' })).toHaveFocus()
    expect(within(group).getByRole('button', { name: 'Or' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('removing an Active row and Clear all raise the undo callback and name the change in the panel', async () => {
    const u = userEvent.setup()
    const undoable = vi.fn()
    render(<Harness initial={{ ...labelFilter(1), priorities: ['high'] }} undoable={undoable} />)
    await u.click(screen.getByRole('button', { name: /^Filters/ }))
    await u.click(screen.getByRole('button', { name: /Remove Priority/ }))
    expect(undoable).toHaveBeenLastCalledWith(expect.objectContaining({ priorities: [] }), expect.stringMatching(/^Priority: .* removed$/), { announce: false })
    expect(screen.getByTestId('filter-added-note')).toHaveTextContent(/removed\.$/)
    await u.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(undoable).toHaveBeenLastCalledWith(EMPTY_FILTER, '2 filters cleared', { announce: false })
  })
})

describe('no-match state with the bar hidden (#2696)', () => {
  it('names the count and offers Show filter bar next to Show all cards', async () => {
    const onBar = vi.fn()
    render(<BoardNoMatchState line="No cards match the active filters" onShowAll={vi.fn()} hiddenBarFilterCount={3} onShowFilterBar={onBar} />)
    expect(screen.getByText('3 filters on')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Show filter bar' }))
    expect(onBar).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Show all cards' })).toBeInTheDocument()
  })

  it('is unchanged with the bar shown', () => {
    render(<BoardNoMatchState line="No cards match the active filters" onShowAll={vi.fn()} />)
    expect(screen.queryByText(/filters? on$/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show filter bar' })).not.toBeInTheDocument()
  })

  it('uses the singular for one filter', () => {
    render(<BoardNoMatchState line="x" onShowAll={vi.fn()} hiddenBarFilterCount={1} onShowFilterBar={vi.fn()} />)
    expect(screen.getByText('1 filter on')).toBeInTheDocument()
  })
})

describe('useFilterUndo (#2696)', () => {
  function setup() {
    const notify = vi.fn()
    const dismiss = vi.fn()
    let filters: FilterState = labelFilter(3)
    let activeId: number | null = 5
    const setFilters = vi.fn((n: FilterState) => { filters = n })
    const setActiveFilterId = vi.fn((n: number | null) => { activeId = n })
    const hook = renderHook(() => useFilterUndo({ filters, setFilters, activeFilterId: activeId, setActiveFilterId, notify, dismiss }))
    return { notify, dismiss, setFilters, setActiveFilterId, hook, get filters() { return filters } }
  }

  it('raises one keyed toast with an Undo action; a second change replaces it and Undo restores the state before the first', () => {
    const t = setup()
    const before = t.filters
    act(() => t.hook.result.current.changeWithUndo({ ...EMPTY_FILTER, labelIds: [101, 102] }, 'Bug 1 removed'))
    act(() => t.hook.result.current.changeWithUndo(EMPTY_FILTER, '2 filters cleared', { announce: false }))
    expect(t.notify).toHaveBeenCalledTimes(2)
    const last = t.notify.mock.calls[1][0]
    expect(last).toMatchObject({ key: FILTERS_UNDO_KEY, variant: 'info', title: '2 filters cleared', announce: false })
    act(() => { last.action.onAction() })
    expect(t.setFilters).toHaveBeenLastCalledWith(before)
    expect(t.setActiveFilterId).toHaveBeenLastCalledWith(5)
    expect(t.notify).toHaveBeenLastCalledWith({ key: FILTERS_UNDO_KEY, variant: 'success', title: 'Filters restored', durationMs: 4000 })
  })

  it('Undo twice restores nothing the second time', () => {
    const t = setup()
    act(() => t.hook.result.current.changeWithUndo(EMPTY_FILTER, 'x'))
    const action = t.notify.mock.calls[0][0].action
    act(() => { action.onAction() })
    const calls = t.setFilters.mock.calls.length
    act(() => { action.onAction() })
    expect(t.setFilters.mock.calls.length).toBe(calls)
  })

  it('ending the run dismisses the toast once, and does nothing when no run is open', () => {
    const t = setup()
    act(() => t.hook.result.current.endRun())
    expect(t.dismiss).not.toHaveBeenCalled()
    act(() => t.hook.result.current.changeWithUndo(EMPTY_FILTER, 'x'))
    act(() => t.hook.result.current.endRun())
    expect(t.dismiss).toHaveBeenCalledWith(FILTERS_UNDO_KEY)
  })

  it('never touches browser history: a clear and an Undo leave its length unchanged', () => {
    const t = setup()
    const length = window.history.length
    act(() => t.hook.result.current.changeWithUndo(EMPTY_FILTER, 'x'))
    act(() => { t.notify.mock.calls[0][0].action.onAction() })
    expect(window.history.length).toBe(length)
  })
})
