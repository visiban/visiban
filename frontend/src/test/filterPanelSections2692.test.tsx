import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterPanel from '../components/Board/FilterPanel'
import { EMPTY_FILTER, countActiveFilters } from '../components/Board/FilterBar'
import type { FilterState } from '../components/Board/FilterBar'
import type { BoardFull, User } from '../types'
import { applyRecent, addedValues, clearFilterRecentPrefs, entryKey, isRecentActive, loadGroupState, loadRecent, recentKey, recordRecent } from '../utils/filterRecent'

// #3176 — Advanced (custom fields, Lane filters, tracks, sub-columns) opens at once here; its closed default is tested in filterPanelAdvanced3176.test.tsx.
beforeEach(() => { sessionStorage.setItem("visiban:filter-panel-advanced-open", "1"); });

const mk = (id: number, name: string): User => ({
  id, username: name, email: `${name}@example.com`, first_name: name, last_name: '', avatar_url: '', display_name: name,
  is_site_admin: false, must_change_password: false, must_change_username: false,
})
const jane = mk(1, 'Jane')
const laura = mk(2, 'Laura')

function board(customCount: number, over: Partial<BoardFull> = {}): BoardFull {
  return {
    id: 7, uid: 'b7', name: 'B', cards: [], columns: [], swimlanes: [],
    labels: [{ id: 100, uid: 'l1', name: 'Bug', color: '#EF4444' }],
    members: [jane, laura].map((user, i) => ({ id: i + 1, user, role: 'admin', is_moderator: false, joined_at: '' })),
    current_user_role: 'admin',
    custom_field_definitions: Array.from({ length: customCount }, (_, i) => ({
      id: 50 + i, name: `Field ${i + 1}`, field_type: 'dropdown', choices: ['Gold', 'Silver'], position: i, show_on_card: false,
    })),
    swimlane_custom_field_definitions: [],
    ...over,
  } as unknown as BoardFull
}

function Harness({ b, initial = EMPTY_FILTER, userId = 9, spy }: { b: BoardFull; initial?: FilterState; userId?: number | null; spy?: (f: FilterState) => void }) {
  const [f, setF] = useState<FilterState>(initial)
  return (
    <FilterPanel
      board={b} filters={f} onChange={(n) => { spy?.(n); setF(n) }} activeCount={countActiveFilters(f)} icon={null}
      savedFilters={[]} activeFilterId={null} onLoadSaved={vi.fn()} filterBarShown={false}
      onToggleFilterBar={vi.fn()} onOpenLaneFilters={vi.fn()} currentUserId={userId}
    />
  )
}
const openPanel = (u: ReturnType<typeof userEvent.setup>) => u.click(screen.getByRole('button', { name: /^Filters/ }))
const search = () => screen.getByRole('textbox', { name: 'Search fields and values to filter' })

beforeEach(() => { localStorage.clear() })

describe('Filter panel sections (#2692)', () => {
  it('under 10 fields is a flat list: no groups, no Recent, no scope chips', async () => {
    const u = userEvent.setup()
    render(<Harness b={board(2)} initial={{ ...EMPTY_FILTER, priorities: ['high'] }} />)
    await openPanel(u)
    expect(screen.queryByTestId('filter-group-card')).toBeNull()
    expect(screen.queryByTestId('filter-panel-recent')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Search in' })).toBeNull()
    expect(within(screen.getByTestId('filter-panel-active')).getByRole('button', { name: /^Priority/ })).toHaveTextContent('High')
    expect(within(screen.getByRole('list', { name: 'Filterable fields' })).getByRole('button', { name: /^Assignee/ })).toBeInTheDocument()
  })

  it('at 10 or more fields: Active first, then grouped rest; scope chips return; a field appears once', async () => {
    const u = userEvent.setup()
    render(<Harness b={board(8)} initial={{ ...EMPTY_FILTER, priorities: ['high'] }} />)
    await openPanel(u)
    expect(screen.getByRole('group', { name: 'Search in' })).toBeInTheDocument()
    const body = screen.getByTestId('filter-panel-body')
    const order = Array.from(body.querySelectorAll('[data-testid="filter-panel-active"], [data-testid^="filter-group-"]')).map((e) => e.getAttribute('data-testid'))
    expect(order).toEqual(['filter-panel-active', 'filter-group-card', 'filter-group-custom'])
    expect(screen.getAllByRole('button', { name: /^Priority/ })).toHaveLength(1)
    // Card fields counts the rest (Search, Assignee, Label, Due date, Blocked), not the active Priority.
    expect(screen.getByRole('button', { name: /^Card fields\s*\d/ })).toHaveTextContent('5')
  })

  it('names the field count in the placeholder from 20 fields', async () => {
    const u = userEvent.setup()
    render(<Harness b={board(20)} />)
    await openPanel(u)
    expect(search()).toHaveAttribute('placeholder', 'Find among 26 fields or values')
  })

  it('opens Card fields only; a group opened or closed by hand is remembered', async () => {
    const u = userEvent.setup()
    render(<Harness b={board(8)} />)
    await openPanel(u)
    expect(screen.getByRole('button', { name: /^Card fields\s*\d/ })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: /^Custom fields\s*\d/ })).toHaveAttribute('aria-expanded', 'false')
    await u.click(screen.getByRole('button', { name: /^Custom fields\s*\d/ }))
    await u.click(screen.getByRole('button', { name: /^Card fields\s*\d/ }))
    expect(loadGroupState(7)).toEqual({ custom: true, card: false })
    await u.keyboard('{Escape}{Escape}') // the open editor first (#2694), then the panel
    await openPanel(u)
    expect(screen.getByRole('button', { name: /^Custom fields\s*\d/ })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: /^Card fields\s*\d/ })).toHaveAttribute('aria-expanded', 'false')
  })

  it('an open group shows 5 rows then "Show N more"', async () => {
    const u = userEvent.setup()
    render(<Harness b={board(8)} />)
    await openPanel(u)
    const card = screen.getByTestId('filter-group-card')
    expect(within(card).getAllByRole('listitem')).toHaveLength(6) // 5 rows + the Show more item
    await u.click(within(card).getByRole('button', { name: 'Show 1 more …' }))
    expect(within(card).queryByRole('button', { name: /Show/ })).toBeNull()
    expect(within(card).getByRole('switch', { name: /^Blocked/ })).toBeInTheDocument()
  })

  it('the default open group is the one holding the most recent filter', async () => {
    localStorage.setItem(recentKey(7, 9), JSON.stringify([{ kind: 'cf', defId: 50, value: 'Gold' }]))
    const u = userEvent.setup()
    render(<Harness b={board(8)} />)
    await openPanel(u)
    expect(screen.getByRole('button', { name: /^Custom fields\s*\d/ })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: /^Card fields\s*\d/ })).toHaveAttribute('aria-expanded', 'false')
  })

  it('folds the Active section to one summary line from 6 active filters', async () => {
    const u = userEvent.setup()
    const many: FilterState = { ...EMPTY_FILTER, priorities: ['high'], labelIds: [100], blockedOnly: true, assigneeIds: [1], dueDate: 'overdue', search: 'x' }
    render(<Harness b={board(8)} initial={many} />)
    await openPanel(u)
    await u.click(screen.getByRole('button', { name: 'Collapse' }))
    expect(screen.getByTestId('filter-panel-active-summary')).toHaveTextContent(/^6 active: .+, .+, .+, …$/)
    await u.click(screen.getByRole('button', { name: 'Expand' }))
    expect(screen.getByRole('list', { name: 'Active filters' })).toBeInTheDocument()
  })

  it('five active filters have no Collapse control', async () => {
    const u = userEvent.setup()
    render(<Harness b={board(8)} initial={{ ...EMPTY_FILTER, priorities: ['high'], labelIds: [100], blockedOnly: true, assigneeIds: [1], dueDate: 'overdue' }} />)
    await openPanel(u)
    expect(screen.queryByRole('button', { name: 'Collapse' })).toBeNull()
  })

  it('a value chip reads "A, B +1" with the full value in its tooltip, capped at 210px', async () => {
    const u = userEvent.setup()
    render(<Harness b={board(8)} initial={{ ...EMPTY_FILTER, assigneeIds: [1, 2, -1] }} />)
    await openPanel(u)
    const row = within(screen.getByTestId('filter-panel-active')).getByRole('button', { name: /^Assignee/ })
    expect(row).toHaveTextContent('Jane, Laura +1')
    expect(row.querySelector('span.max-w-\\[210px\\]')).not.toBeNull()
  })

  it('rows never re-sort while the panel is open: a newly filtered field stays in its group', async () => {
    const u = userEvent.setup()
    render(<Harness b={board(8)} />)
    await openPanel(u)
    await u.click(screen.getByRole('button', { name: /^Priority/ }))
    await u.click(screen.getByRole('checkbox', { name: 'High' }))
    expect(screen.queryByTestId('filter-panel-active')).toBeNull()
    expect(within(screen.getByTestId('filter-group-card')).getByRole('button', { name: /^Priority/ })).toHaveTextContent('High')
    // Closed and reopened, it moves up into Active.
    await u.keyboard('{Escape}{Escape}') // the open editor first (#2694), then the panel
    await openPanel(u)
    expect(within(screen.getByTestId('filter-panel-active')).getByRole('button', { name: /^Priority/ })).toBeInTheDocument()
  })

  it('arrow keys walk Active, Recent, group headers and rows as one list', async () => {
    localStorage.setItem(recentKey(7, 9), JSON.stringify([{ kind: 'assignee', value: '2' }]))
    const u = userEvent.setup()
    render(<Harness b={board(8)} initial={{ ...EMPTY_FILTER, priorities: ['high'] }} />)
    await openPanel(u)
    await u.keyboard('{ArrowDown}')
    const seen: string[] = []
    for (let i = 0; i < 4; i++) { seen.push((document.activeElement as HTMLElement).textContent ?? ''); await u.keyboard('{ArrowDown}') }
    expect(seen).toEqual(['PriorityHigh', 'Assignee:Laura', 'Card fields5', 'SearchAny'])
  })

  it('Delete on an Active row removes it; the neighbor, else the previous, else search takes focus', async () => {
    const u = userEvent.setup()
    const spy = vi.fn()
    render(<Harness b={board(8)} initial={{ ...EMPTY_FILTER, priorities: ['high'], blockedOnly: true }} spy={spy} />)
    await openPanel(u)
    const group = screen.getByTestId('filter-panel-active')
    within(group).getByRole('button', { name: /^Priority/ }).focus()
    await u.keyboard('{Delete}')
    expect(spy).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, blockedOnly: true })
    expect(within(group).getByRole('switch', { name: /^Blocked/ })).toHaveFocus()
    await u.keyboard('{Backspace}')
    expect(search()).toHaveFocus()
  })
})

describe('Filter panel Active row removal focus (#2692)', () => {
  const three: FilterState = { ...EMPTY_FILTER, priorities: ['high'], blockedOnly: true, assigneeIds: [2] }
  const rows = () => [...screen.getByTestId('filter-panel-active').querySelectorAll<HTMLElement>('[data-fp-active-row]')]

  it('deleting the last Active row moves focus to the previous row', async () => {
    const u = userEvent.setup()
    render(<Harness b={board(8)} initial={three} />)
    await openPanel(u)
    const before = rows()
    expect(before).toHaveLength(3)
    before[2].focus()
    await u.keyboard('{Delete}')
    expect(before[1]).toHaveFocus()
  })

  it('deleting a middle Active row moves focus to the next row', async () => {
    const u = userEvent.setup()
    render(<Harness b={board(8)} initial={three} />)
    await openPanel(u)
    const before = rows()
    before[1].focus()
    await u.keyboard('{Delete}')
    expect(before[2]).toHaveFocus()
  })
})

describe('Filter panel Recent (#2692)', () => {
  it('remembers the last values applied, shows one-click rows, and hides one that is already active', async () => {
    const u = userEvent.setup()
    render(<Harness b={board(8)} />)
    await openPanel(u)
    await u.click(screen.getByRole('button', { name: /^Assignee/ }))
    await u.click(screen.getByRole('checkbox', { name: 'Laura' }))
    expect(loadRecent(7, 9)).toEqual([{ kind: 'assignee', value: '2' }])
    await u.keyboard('{Escape}{Escape}') // the open editor first (#2694), then the panel
    await openPanel(u)
    // Laura is active now, so her Recent row is not shown.
    expect(screen.queryByTestId('filter-panel-recent')).toBeNull()
    await u.click(within(screen.getByTestId('filter-panel-active')).getByRole('button', { name: 'Remove Assignee filter' }))
    await u.keyboard('{Escape}{Escape}') // the open editor first (#2694), then the panel
    await openPanel(u)
    await u.click(within(screen.getByTestId('filter-panel-recent')).getByRole('button', { name: 'Assignee: Laura' }))
    expect(screen.queryByTestId('filter-panel-active')).toBeNull()
    expect(within(screen.getByTestId('filter-group-card')).getByRole('button', { name: /^Assignee/ })).toHaveTextContent('Laura')
  })

  it('without a user there is no Recent', async () => {
    localStorage.setItem(recentKey(7, 9), JSON.stringify([{ kind: 'assignee', value: '2' }]))
    const u = userEvent.setup()
    render(<Harness b={board(8)} userId={null} />)
    await openPanel(u)
    expect(screen.queryByTestId('filter-panel-recent')).toBeNull()
  })

  it('hides a Recent row whose value is gone from the board', async () => {
    localStorage.setItem(recentKey(7, 9), JSON.stringify([{ kind: 'assignee', value: '404' }, { kind: 'label', value: '100' }, { kind: 'cf', defId: 50, value: 'Bronze' }]))
    const u = userEvent.setup()
    render(<Harness b={board(8)} />)
    await openPanel(u)
    const recent = screen.getByTestId('filter-panel-recent')
    expect(within(recent).getAllByRole('button').map((b) => b.textContent)).toEqual(['Label:Bug'])
  })
})

describe('filterRecent store (#2692)', () => {
  const f = (over: Partial<FilterState>): FilterState => ({ ...EMPTY_FILTER, ...over })

  it('addedValues reports only what is new', () => {
    const next = f({ assigneeIds: [1, 2], labelIds: [100], priorities: ['high'], customFields: { 50: { kind: 'choice', values: ['Gold'] }, 51: { kind: 'text', query: 'x' } } })
    const prev = f({ assigneeIds: [1] })
    expect(addedValues(prev, next).map((e) => entryKey(e))).toEqual(['assignee::2', 'label::100', 'priority::high', 'cf:50:Gold'])
  })

  it('applyRecent adds the value and isRecentActive sees it', () => {
    for (const e of [
      { kind: 'assignee' as const, value: '2' }, { kind: 'label' as const, value: '100' }, { kind: 'priority' as const, value: 'high' },
      { kind: 'cf' as const, defId: 50, value: 'Gold' },
    ]) {
      const next = applyRecent(EMPTY_FILTER, e)
      expect(isRecentActive(EMPTY_FILTER, e)).toBe(false)
      expect(isRecentActive(next, e)).toBe(true)
      expect(applyRecent(next, e)).toBe(next)
    }
    const multi = applyRecent(f({ customFields: { 50: { kind: 'multi_choice', values: ['A'] } } }), { kind: 'cf', defId: 50, value: 'B' })
    expect(multi.customFields[50]).toEqual({ kind: 'multi_choice', values: ['A', 'B'] })
  })

  it('recordRecent puts new values first, dedupes, prunes stale ones, and caps the list', () => {
    recordRecent(7, 9, [{ kind: 'label', value: '1' }, { kind: 'label', value: '2' }], () => true)
    const out = recordRecent(7, 9, [{ kind: 'label', value: '2' }], (e) => e.value !== '1')
    expect(out.map((e) => entryKey(e))).toEqual(['label::2'])
    const many = Array.from({ length: 15 }, (_, i) => ({ kind: 'label' as const, value: String(i) }))
    expect(recordRecent(7, 9, many, () => true)).toHaveLength(10)
    expect(recordRecent(7, null, many, () => true)).toEqual([])
  })

  it('is keyed per user and per board, cleared on sign-out, and tolerant of bad storage', () => {
    recordRecent(7, 9, [{ kind: 'label', value: '1' }], () => true)
    recordRecent(7, 10, [{ kind: 'label', value: '2' }], () => true)
    expect(loadRecent(7, 9)).toEqual([{ kind: 'label', value: '1' }])
    expect(loadRecent(8, 9)).toEqual([])
    localStorage.setItem('board:7:filters', '{}')
    clearFilterRecentPrefs()
    expect(loadRecent(7, 9)).toEqual([])
    expect(loadRecent(7, 10)).toEqual([])
    expect(localStorage.getItem('board:7:filters')).toBe('{}')
    localStorage.setItem(recentKey(7, 9), 'not json')
    expect(loadRecent(7, 9)).toEqual([])
    localStorage.setItem(recentKey(7, 9), JSON.stringify([{ kind: 'nope', value: 1 }]))
    expect(loadRecent(7, 9)).toEqual([])
    localStorage.setItem('board:7:filter-groups', '[1]')
    expect(loadGroupState(7)).toEqual({})
    localStorage.setItem('board:7:filter-groups', 'not json')
    expect(loadGroupState(7)).toEqual({})
  })

  it('never throws when storage is unavailable', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full') })
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    expect(() => recordRecent(7, 9, [{ kind: 'label', value: '1' }], () => true)).not.toThrow()
    expect(loadRecent(7, 9)).toEqual([])
    expect(loadGroupState(7)).toEqual({})
    spy.mockRestore()
    get.mockRestore()
  })
})
