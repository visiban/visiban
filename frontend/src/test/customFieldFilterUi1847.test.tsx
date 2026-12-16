import { describe, it, expect, vi, beforeEach } from "vitest";
import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterPanel from '../components/Board/FilterPanel'
import FilterBar, { EMPTY_FILTER, countActiveFilters } from '../components/Board/FilterBar'
import type { FilterState } from '../components/Board/FilterBar'
import type { BoardFull } from '../types'

// #3176 — Advanced (custom fields, Lane filters, tracks, sub-columns) opens at once here; its closed default is tested in filterPanelAdvanced3176.test.tsx.
beforeEach(() => { sessionStorage.setItem("visiban:filter-panel-advanced-open", "1"); });

// #1847 operator editors, #1850 toolbar labels / one-step add / one formatter,
// #1309 the And / Or switch and the "Matching any" chip.

const board = {
  id: 1, uid: 'b1', name: 'B', cards: [], columns: [], swimlanes: [], labels: [], members: [],
  current_user_role: 'admin',
  custom_field_definitions: [
    { id: 1, name: 'Launch', field_type: 'date', choices: [], position: 0, show_on_card: false },
    { id: 2, name: 'Owner', field_type: 'text', choices: [], position: 1, show_on_card: false },
    { id: 3, name: 'Tier', field_type: 'dropdown', choices: ['Gold', 'Silver'], position: 2, show_on_card: false },
    { id: 4, name: 'Tags', field_type: 'multi_select', choices: ['web', 'api'], position: 3, show_on_card: false },
    { id: 5, name: 'Signed', field_type: 'checkbox', choices: [], position: 4, show_on_card: false },
  ],
  swimlane_custom_field_definitions: [],
} as unknown as BoardFull

// One field per panel test: the panel shows a few rows per group before "Show all".
function setupPanel(initial: FilterState = EMPTY_FILTER, only?: number[]) {
  const seen: FilterState[] = []
  const shown = only ?? Object.keys(initial.customFields).map(Number)
  const panelBoard = { ...board, custom_field_definitions: board.custom_field_definitions.filter((d) => shown.length === 0 || shown.includes(d.id)) } as BoardFull
  function Harness() {
    const [filters, setFilters] = useState(initial)
    return (
      <FilterPanel
        board={panelBoard}
        filters={filters}
        onChange={(f) => { seen.push(f); setFilters(f) }}
        activeCount={countActiveFilters(filters)}
        icon={null}
        savedFilters={[]}
        activeFilterId={null}
        onLoadSaved={() => {}}
        filterBarShown={false}
        onToggleFilterBar={() => {}}
        onOpenLaneFilters={() => {}}
      />
    )
  }
  render(<Harness />)
  return { last: () => seen[seen.length - 1] }
}

async function openRow(u: ReturnType<typeof userEvent.setup>, name: string) {
  await u.click(screen.getByRole('button', { name: /^Filters/ }))
  await u.click(screen.getByRole('button', { name: (n: string) => n.startsWith(name) }))
}

async function pick(u: ReturnType<typeof userEvent.setup>, field: string, label: string) {
  await u.click(screen.getByRole('button', { name: (n: string) => n.endsWith(`, ${field} operator`) }))
  await u.click(screen.getByRole('menuitem', { name: label }))
}

describe('operator editors in the Filter panel (#1847)', () => {
  it('date: before writes an exclusive max and leaves equals empty; the row reads it back', async () => {
    const u = userEvent.setup()
    const { last } = setupPanel(EMPTY_FILTER, [1])
    await openRow(u, 'Launch')
    await pick(u, 'Launch', 'before')
    fireEvent.change(screen.getByLabelText('Launch before'), { target: { value: '2026-11-03' } })
    expect(last()!.customFields[1]).toEqual({ kind: 'date', equals: '', op: 'before', max: '2026-11-03' })
  })

  it('date: in a period offers the relative presets', async () => {
    const u = userEvent.setup()
    const { last } = setupPanel(EMPTY_FILTER, [1])
    await openRow(u, 'Launch')
    await pick(u, 'Launch', 'in a period')
    expect(last()!.customFields[1]).toEqual({ kind: 'date', equals: '', op: 'relative', preset: 'overdue' })
    await u.click(screen.getByRole('button', { name: /, Launch period$/ }))
    await u.click(screen.getByRole('menuitem', { name: 'next 7 days' }))
    expect(last()!.customFields[1]).toEqual({ kind: 'date', equals: '', op: 'relative', preset: 'next_7' })
  })

  it('date: between with the dates the wrong way round says nothing will match', async () => {
    const u = userEvent.setup()
    setupPanel({ ...EMPTY_FILTER, customFields: { 1: { kind: 'date', equals: '', op: 'between', min: '2026-12-01', max: '2026-11-01' } } })
    await openRow(u, 'Launch')
    expect(screen.getByRole('alert')).toHaveTextContent('no cards will match')
  })

  it('text: is exactly keeps the typed text in operand', async () => {
    const u = userEvent.setup()
    const { last } = setupPanel(EMPTY_FILTER, [2])
    await openRow(u, 'Owner')
    await u.type(screen.getByRole('textbox', { name: 'Owner' }), 'Bob')
    await pick(u, 'Owner', 'is exactly')
    expect(last()!.customFields[2]).toEqual({ kind: 'text', query: '', op: 'exact', operand: 'Bob' })
    await pick(u, 'Owner', 'is empty')
    expect(screen.getByText('Matches cards where this field is empty.')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Owner' })).toBeNull()
  })

  it('dropdown: is none of moves the checklist into operands', async () => {
    const u = userEvent.setup()
    const { last } = setupPanel(EMPTY_FILTER, [3])
    await openRow(u, 'Tier')
    await pick(u, 'Tier', 'is none of')
    await u.click(screen.getByRole('checkbox', { name: /Gold/ }))
    expect(last()!.customFields[3]).toEqual({ kind: 'choice', values: [], op: 'not_in', operands: ['Gold'] })
  })

  it('multi-select: has all of, and is empty hides the checklist', async () => {
    const u = userEvent.setup()
    const { last } = setupPanel(EMPTY_FILTER, [4])
    await openRow(u, 'Tags')
    await pick(u, 'Tags', 'has all of')
    await u.click(screen.getByRole('checkbox', { name: /web/ }))
    expect(last()!.customFields[4]).toEqual({ kind: 'multi_choice', values: [], op: 'all', operands: ['web'] })
    await pick(u, 'Tags', 'has a value')
    expect(screen.queryByRole('checkbox', { name: /web/ })).toBeNull()
  })

  it('checkbox: no operator menu', async () => {
    const u = userEvent.setup()
    setupPanel(EMPTY_FILTER, [5])
    await openRow(u, 'Signed')
    expect(screen.queryByRole('button', { name: /, Signed operator$/ })).toBeNull()
    expect(screen.getByRole('checkbox', { name: /Yes/ })).toBeInTheDocument()
  })
})

describe('the And / Or switch (#1309)', () => {
  const two: FilterState = {
    ...EMPTY_FILTER,
    customFields: { 2: { kind: 'text', query: 'bob' }, 3: { kind: 'choice', values: ['Gold'] } },
  }

  it('is hidden with fewer than two joined filters', async () => {
    const u = userEvent.setup()
    setupPanel({ ...EMPTY_FILTER, customFields: { 2: { kind: 'text', query: 'bob' } } })
    await u.click(screen.getByRole('button', { name: /^Filters/ }))
    expect(screen.queryByRole('group', { name: 'Match filters with' })).toBeNull()
  })

  it('sets cardJoin to or, and back to absent for and', async () => {
    const u = userEvent.setup()
    const { last } = setupPanel(two)
    await u.click(screen.getByRole('button', { name: /^Filters/ }))
    const group = screen.getByRole('group', { name: 'Match filters with' })
    expect(within(group).getByRole('button', { name: /And/ })).toHaveAttribute('aria-pressed', 'true')
    await u.click(within(group).getByRole('button', { name: /Or/ }))
    expect(last()!.cardJoin).toBe('or')
    await u.click(within(group).getByRole('button', { name: /And/ }))
    expect(last()).not.toHaveProperty('cardJoin')
  })
})

const barBoard = board

function renderBar(filters: FilterState, onChange = (_f: FilterState) => {}) {
  return render(<FilterBar board={barBoard} filters={filters} onChange={onChange} />)
}

describe('toolbar controls (#1850)', () => {
  it('a text, date or number control shows its field name as a visible label', () => {
    renderBar({ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [1, 2] })
    expect(screen.getByText('Launch')).toBeVisible()
    expect(screen.getByLabelText('Launch')).toHaveAttribute('type', 'date')
    expect(screen.getByRole('textbox', { name: 'Owner' })).toHaveAttribute('placeholder', 'contains…')
  })

  it('an active non-default operator shows read-only, in the chip formatter\'s words', () => {
    renderBar({ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [1], customFields: { 1: { kind: 'date', equals: '', op: 'relative', preset: 'today' } } })
    expect(screen.getByRole('textbox', { name: 'Launch filter' })).toHaveValue('today')
    expect(screen.getByRole('textbox', { name: 'Launch filter' })).toHaveAttribute('readonly')
  })

  it('the read-only summary honors the user\'s date format (#1847)', () => {
    render(<FilterBar board={barBoard} filters={{ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [1], customFields: { 1: { kind: 'date', equals: '', op: 'before', max: '2026-11-03' } } }} onChange={vi.fn()} userDateFormat="DD/MM/YYYY" />)
    expect(screen.getByRole('textbox', { name: 'Launch filter' })).toHaveValue('before 03/11/2026')
  })

  it('the field name stays visible on a phone, truncated with a title, never sr-only (#1850)', () => {
    renderBar({ ...EMPTY_FILTER, visibleCustomFieldFilterIds: [2] })
    const name = screen.getByText('Owner')
    expect(name).toBeVisible()
    expect(name).toHaveAttribute('title', 'Owner')
    expect(name.className).not.toContain('sr-only')
    expect(name.className).toContain('max-sm:max-w-')
  })

  it('picking one field from "+ Custom fields" focuses its new input', async () => {
    const u = userEvent.setup()
    function Harness() {
      const [f, setF] = useState<FilterState>(EMPTY_FILTER)
      return <FilterBar board={barBoard} filters={f} onChange={setF} />
    }
    render(<Harness />)
    await u.click(screen.getByRole('button', { name: /\+ Custom fields/ }))
    await u.click(screen.getByRole('checkbox', { name: 'Owner' }))
    expect(screen.getByRole('textbox', { name: 'Owner' })).toHaveFocus()
    expect(screen.queryByRole('checkbox', { name: 'Launch' })).toBeNull() // the picker closed
  })

  it('picking a dropdown field opens its menu at once', async () => {
    const u = userEvent.setup()
    function Harness() {
      const [f, setF] = useState<FilterState>(EMPTY_FILTER)
      return <FilterBar board={barBoard} filters={f} onChange={setF} />
    }
    render(<Harness />)
    await u.click(screen.getByRole('button', { name: /\+ Custom fields/ }))
    await u.click(screen.getByRole('checkbox', { name: 'Tier' }))
    expect(await screen.findByRole('checkbox', { name: /Gold/ })).toBeInTheDocument()
  })

  it('shows a "Matching any" chip while or joins 2+ filters; dismiss goes back to and', async () => {
    const u = userEvent.setup()
    const calls: FilterState[] = []
    const or: FilterState = { ...EMPTY_FILTER, cardJoin: 'or', customFields: { 2: { kind: 'text', query: 'bob' }, 3: { kind: 'choice', values: ['Gold'] } } }
    renderBar(or, (f) => calls.push(f))
    expect(screen.getByText('Matching any')).toBeInTheDocument()
    await u.click(screen.getByRole('button', { name: /Remove.*Matching any|Matching any.*remove/i }))
    expect(calls[calls.length - 1].cardJoin).toBeUndefined()
  })

  it('no "Matching any" chip with only one joined filter', () => {
    renderBar({ ...EMPTY_FILTER, cardJoin: 'or', customFields: { 2: { kind: 'text', query: 'bob' } } })
    expect(screen.queryByText('Matching any')).toBeNull()
  })
})
