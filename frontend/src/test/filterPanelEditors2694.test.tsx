import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterPanel from '../components/Board/FilterPanel'
import { EMPTY_FILTER, countActiveFilters } from '../components/Board/FilterBar'
import type { FilterState } from '../components/Board/FilterBar'
import type { BoardFull, User } from '../types'

// #3176 — Advanced (custom fields, Lane filters, tracks, sub-columns) opens at once here; its closed default is tested in filterPanelAdvanced3176.test.tsx.
beforeEach(() => { sessionStorage.setItem("visiban:filter-panel-advanced-open", "1"); });

const mk = (id: number, name: string): User => ({
  id, username: name, email: `${name}@example.com`, first_name: name, last_name: '', avatar_url: '', display_name: name,
  is_site_admin: false, must_change_password: false, must_change_username: false,
})
const jane = mk(1, 'Jane')
const laura = mk(2, 'Laura')
const card = (id: number, over: Record<string, unknown> = {}) => ({
  id, title: `C${id}`, description: '', priority: 'medium', assignee: null, labels: [], custom_field_values: [], blocked_by: [], ...over,
})

function board(over: Partial<BoardFull> = {}): BoardFull {
  return {
    id: 7, uid: 'b7', name: 'B', columns: [], swimlanes: [],
    cards: [
      card(1, { assignee: jane, priority: 'high', labels: [{ id: 100, name: 'Bug' }], custom_field_values: [{ field_definition: 50, value: 'Gold' }] }),
      card(2, { assignee: jane, labels: [{ id: 100, name: 'Bug' }] }),
      card(3, { assignee: laura }),
    ],
    labels: [{ id: 100, uid: 'l1', name: 'Bug', color: '#EF4444' }],
    members: [jane, laura].map((user, i) => ({ id: i + 1, user, role: 'admin', is_moderator: false, joined_at: '' })),
    current_user_role: 'admin',
    custom_field_definitions: [{ id: 50, name: 'Tier', field_type: 'dropdown', choices: ['Gold', 'Silver'], position: 0, show_on_card: false }],
    swimlane_custom_field_definitions: [],
    ...over,
  } as unknown as BoardFull
}

function Harness({ b, spy }: { b: BoardFull; spy?: (f: FilterState) => void }) {
  const [f, setF] = useState<FilterState>(EMPTY_FILTER)
  return (
    <FilterPanel
      board={b} filters={f} onChange={(n) => { spy?.(n); setF(n) }} activeCount={countActiveFilters(f)} icon={null}
      savedFilters={[]} activeFilterId={null} onLoadSaved={vi.fn()} filterBarShown={false}
      onToggleFilterBar={vi.fn()} onOpenLaneFilters={vi.fn()} currentUserId={9}
    />
  )
}

// #3199 — Priority, Parent, custom fields, Sub-column, Track state and Lane filters sit behind Advanced; open it when closed.
const openAdvanced = async (u: ReturnType<typeof userEvent.setup>) => {
  const b = screen.queryByRole('button', { name: /^Advanced/ })
  if (b && b.getAttribute('aria-expanded') === 'false') await u.click(b)
}
const openPanel = async (u: ReturnType<typeof userEvent.setup>) => { await u.click(screen.getByRole('button', { name: /^Filters/ })); await openAdvanced(u) }
const row = (name: RegExp) => screen.getByRole('button', { name })
const manyLabels = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 200 + i, uid: `l${i}`, name: `Label ${i + 1}`, color: '#EF4444' }))

beforeEach(() => { localStorage.clear() })

describe('Filter panel inline editors (#2694)', () => {
  it('Enter and Right open the editor in the row, Left closes it, and focus returns to the row', async () => {
    const u = userEvent.setup()
    render(<Harness b={board()} />)
    await openPanel(u)
    row(/^Assignee/).focus()
    await u.keyboard('{Enter}')
    expect(row(/^Assignee/)).toHaveAttribute('aria-expanded', 'true')
    // The editor sits in the row's list item, and focus lands on its first control.
    expect(within(row(/^Assignee/).closest('li')!).getByRole('group', { name: 'Assignee' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Unassigned' })).toHaveFocus()
    // Left from an editor checkbox closes it and returns to the row.
    await u.keyboard('{ArrowLeft}')
    expect(row(/^Assignee/)).toHaveAttribute('aria-expanded', 'false')
    expect(row(/^Assignee/)).toHaveFocus()
    // Right opens; Left on the row closes (Right again is idempotent).
    row(/^Label/).focus()
    await u.keyboard('{ArrowRight}')
    expect(row(/^Label/)).toHaveAttribute('aria-expanded', 'true')
    row(/^Label/).focus()
    await u.keyboard('{ArrowRight}')
    expect(row(/^Label/)).toHaveAttribute('aria-expanded', 'true')
    await u.keyboard('{ArrowLeft}')
    expect(row(/^Label/)).toHaveAttribute('aria-expanded', 'false')
    // Left on a closed row does nothing.
    await u.keyboard('{ArrowLeft}')
    expect(row(/^Label/)).toHaveFocus()
  })

  it('only one editor is open at a time, by mouse and keyboard', async () => {
    const u = userEvent.setup()
    render(<Harness b={board()} />)
    await openPanel(u)
    await u.click(row(/^Assignee/))
    await u.click(row(/^Priority/))
    expect(row(/^Assignee/)).toHaveAttribute('aria-expanded', 'false')
    expect(row(/^Priority/)).toHaveAttribute('aria-expanded', 'true')
    row(/^Label/).focus()
    await u.keyboard('{ArrowRight}')
    expect(row(/^Priority/)).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getAllByRole('group').filter((g) => ['Assignee', 'Priority', 'Label'].includes(g.getAttribute('aria-label') ?? ''))).toHaveLength(1)
  })

  it('checklist options carry their card counts, described rather than in the name, and each toggle applies at once', async () => {
    const u = userEvent.setup()
    const spy = vi.fn()
    render(<Harness b={board()} spy={spy} />)
    await openPanel(u)
    await u.click(row(/^Assignee/))
    expect(screen.getByRole('checkbox', { name: 'Jane' })).toHaveAccessibleDescription('2 cards')
    expect(screen.getByRole('checkbox', { name: 'Laura' })).toHaveAccessibleDescription('1 card')
    expect(screen.getByRole('checkbox', { name: 'Unassigned' })).toHaveAccessibleDescription('0 cards')
    await u.click(screen.getByRole('checkbox', { name: 'Jane' }))
    expect(spy).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, assigneeIds: [1] })
    await u.click(row(/^Label/))
    expect(screen.getByRole('checkbox', { name: 'Bug' })).toHaveAccessibleDescription('2 cards')
    await u.click(row(/^Priority/))
    expect(screen.getByRole('checkbox', { name: 'High' })).toHaveAccessibleDescription('1 card')
    await u.click(row(/^Tier/))
    expect(screen.getByRole('checkbox', { name: 'Gold' })).toHaveAccessibleDescription('1 card')
    expect(screen.getByRole('checkbox', { name: 'Silver' })).toHaveAccessibleDescription('0 cards')
  })

  it('a multi-select shows no counts (its values share one stored string)', async () => {
    const u = userEvent.setup()
    const b = board({ custom_field_definitions: [{ id: 51, name: 'Tags', field_type: 'multi_select', choices: ['a', 'b'], position: 0, show_on_card: false }] as never })
    render(<Harness b={b} />)
    await openPanel(u)
    await u.click(row(/^Tags/))
    expect(screen.getByRole('checkbox', { name: 'a' })).not.toHaveAttribute('aria-describedby')
  })

  it('an inner search appears over 8 options, narrows them, and says when nothing matches', async () => {
    const u = userEvent.setup()
    render(<Harness b={board({ labels: manyLabels(9) as never })} />)
    await openPanel(u)
    await u.click(row(/^Label/))
    const inner = screen.getByRole('textbox', { name: 'Search Label options' })
    expect(inner).toHaveFocus()
    expect(screen.getAllByRole('checkbox')).toHaveLength(9)
    await u.type(inner, 'label 9')
    expect(screen.getAllByRole('checkbox').map((c) => c.closest('label')?.textContent)).toEqual(['Label 90'])
    await u.clear(inner)
    await u.type(inner, 'zzz')
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(screen.getByText('No matching options.')).toBeInTheDocument()
  })

  it('has no inner search at 8 options or fewer', async () => {
    const u = userEvent.setup()
    render(<Harness b={board({ labels: manyLabels(8) as never })} />)
    await openPanel(u)
    await u.click(row(/^Label/))
    expect(screen.queryByRole('textbox', { name: 'Search Label options' })).toBeNull()
    expect(screen.getAllByRole('checkbox')).toHaveLength(8)
  })

  it('Blocked is a switch in its row: it toggles at once, never expands, and Right does nothing', async () => {
    const u = userEvent.setup()
    const spy = vi.fn()
    render(<Harness b={board()} spy={spy} />)
    await openPanel(u)
    const sw = screen.getByRole('switch', { name: /^Blocked/ })
    expect(sw).toHaveAttribute('aria-checked', 'false')
    expect(sw).not.toHaveAttribute('aria-expanded')
    expect(sw).toHaveAccessibleDescription('0 blocked cards')
    sw.focus()
    await u.keyboard('{ArrowRight}')
    expect(spy).not.toHaveBeenCalled()
    await u.keyboard('{Enter}')
    expect(spy).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, blockedOnly: true })
    expect(screen.getByRole('switch', { name: /^Blocked/ })).toHaveAttribute('aria-checked', 'true')
    await u.click(screen.getByRole('switch', { name: /^Blocked/ }))
    expect(spy).toHaveBeenLastCalledWith({ ...EMPTY_FILTER, blockedOnly: false })
  })

  it('Escape closes the open editor first, then a typed query, then the panel', async () => {
    const u = userEvent.setup()
    render(<Harness b={board()} />)
    await openPanel(u)
    await u.type(screen.getByRole('textbox', { name: 'Search fields and values to filter' }), 'assi')
    await u.click(row(/Assignee/))
    expect(row(/Assignee/)).toHaveAttribute('aria-expanded', 'true')
    await u.keyboard('{Escape}')
    expect(row(/Assignee/)).toHaveAttribute('aria-expanded', 'false')
    expect(row(/Assignee/)).toHaveFocus()
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Search fields and values to filter' })).toHaveValue('assi')
    await u.keyboard('{Escape}')
    expect(screen.getByRole('textbox', { name: 'Search fields and values to filter' })).toHaveValue('')
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument()
    await u.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a mouse-opened editor also takes focus, and every editor row is a 44px target on a phone', async () => {
    const u = userEvent.setup()
    render(<Harness b={board()} />)
    await openPanel(u)
    await u.click(row(/^Priority/))
    expect(screen.getByRole('checkbox', { name: 'Low' })).toHaveFocus()
    expect(row(/^Priority/).className).toContain('max-sm:min-h-11')
    expect(screen.getByRole('checkbox', { name: 'High' }).closest('label')!.className).toContain('max-sm:min-h-11')
  })
})
