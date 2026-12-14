import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterRowEditor from '../components/Board/FilterRowEditor'
import { firstEditorFocusable } from '../components/Board/filterEditorFocus'
import FilterBar, { EMPTY_FILTER, type FilterState } from '../components/Board/FilterBar'
import { filterCards } from '../utils/filterCards'
import { normalizeFiltersForSave } from '../utils/customFieldFilter'
import { oracleFilterCards } from './filterCardsAndOracle1309'
import type { BoardFull, Card, Label } from '../types'

// #3048 — match any / match all within the Label filter. Absent keeps today's
// meaning (labels match all), so every saved filter from before returns the
// same cards; "or" passes a card with any one picked label.

const L1 = { id: 1, name: 'Bug', color: '#f00' } as Label
const L2 = { id: 2, name: 'UI', color: '#0f0' } as Label
const L3 = { id: 3, name: 'API', color: '#00f' } as Label

function card(id: number, labels: Label[], extra: Partial<Card> = {}): Card {
  return {
    id, uid: `c${id}`, column: 10, swimlane: 20, title: `Card ${id}`, description: '', priority: 'medium',
    assignee: null, labels, due_date: null, weight: 1, position: 0, created_by: null,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', last_moved_at: null,
    attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 1,
    custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...extra,
  } as Card
}

const cards = [card(1, [L1, L2]), card(2, [L1]), card(3, [L2]), card(4, [L3]), card(5, [])]
const two: FilterState = { ...EMPTY_FILTER, labelIds: [1, 2] }

describe('filterCards labelJoin (#3048)', () => {
  it('absent means all: a filter saved before the key returns exactly the pre-#3048 cards', () => {
    expect(filterCards(cards, two)).toEqual([1])
    expect(filterCards(cards, two)).toEqual(oracleFilterCards(cards, two))
    expect(filterCards(cards, { ...two, labelJoin: 'and' })).toEqual([1])
  })

  it('absent equals the frozen pre-change filter on many label combinations', () => {
    const pool = [L1, L2, L3]
    const many = Array.from({ length: 64 }, (_, i) => card(i + 1, pool.filter((_l, b) => (i >> b) & 1)))
    for (const labelIds of [[1], [1, 2], [2, 3], [1, 2, 3]]) {
      const f = { ...EMPTY_FILTER, labelIds }
      expect(filterCards(many, f)).toEqual(oracleFilterCards(many, f))
    }
  })

  it('"or" passes a card with any one picked label', () => {
    expect(filterCards(cards, { ...two, labelJoin: 'or' })).toEqual([1, 2, 3])
  })

  it('composes with the across-dimension join', () => {
    const urgent = card(6, [L3], { priority: 'urgent' })
    const f: FilterState = { ...two, labelJoin: 'or', priorities: ['urgent'], cardJoin: 'or' }
    expect(filterCards([...cards, urgent], f)).toEqual([1, 2, 3, 6])
    expect(filterCards([...cards, urgent], { ...f, cardJoin: 'and' })).toEqual([])
  })

  it('normalizeFiltersForSave keeps "or" and drops the default "and"', () => {
    expect(normalizeFiltersForSave({ ...two, labelJoin: 'or' }).labelJoin).toBe('or')
    expect(normalizeFiltersForSave({ ...two, labelJoin: 'and' })).not.toHaveProperty('labelJoin')
    expect(normalizeFiltersForSave(two)).not.toHaveProperty('labelJoin')
  })
})

const board = {
  id: 1, uid: 'b1', name: 'B', cards, columns: [], labels: [L1, L2, L3], members: [], swimlanes: [],
  current_user_role: 'admin', custom_field_definitions: [], swimlane_custom_field_definitions: [],
} as unknown as BoardFull

describe('Label editor All / Any control (#3048)', () => {
  it('stays in place with fewer than two labels picked, with a hint, so the list never shifts', () => {
    render(<FilterRowEditor board={board} rowId="label" filters={{ ...EMPTY_FILTER, labelIds: [1] }} onChange={vi.fn()} idPrefix="t" />)
    expect(screen.getByRole('group', { name: 'Match labels' })).toBeInTheDocument()
    expect(screen.getByText('applies with 2+ labels')).toBeInTheDocument()
  })

  it('an opened editor focuses the first label, not the All / Any switch above it', () => {
    const { container } = render(<FilterRowEditor board={board} rowId="label" filters={two} onChange={vi.fn()} idPrefix="t" />)
    expect(firstEditorFocusable(container)).toBe(screen.getByRole('checkbox', { name: /Bug/ }))
    expect(firstEditorFocusable(null)).toBeNull()
  })

  it('is hidden on a board with fewer than two labels', () => {
    const oneLabel = { ...board, labels: [L1] } as BoardFull
    render(<FilterRowEditor board={oneLabel} rowId="label" filters={{ ...EMPTY_FILTER, labelIds: [1] }} onChange={vi.fn()} idPrefix="t" />)
    expect(screen.queryByRole('group', { name: 'Match labels' })).toBeNull()
  })

  it('reads All by default and switches to Any, then back without a stored "and"', async () => {
    const onChange = vi.fn()
    const { rerender } = render(<FilterRowEditor board={board} rowId="label" filters={two} onChange={onChange} idPrefix="t" />)
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'Any' }))
    const next = onChange.mock.calls.at(-1)![0] as FilterState
    expect(next.labelJoin).toBe('or')
    rerender(<FilterRowEditor board={board} rowId="label" filters={next} onChange={onChange} idPrefix="t" />)
    expect(screen.getByRole('button', { name: 'Any' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'All' }))
    expect(onChange.mock.calls.at(-1)![0]).not.toHaveProperty('labelJoin')
  })
})

describe('Filter bar "Any of these labels" chip (#3048)', () => {
  it('shows ahead of the label chips when Any applies, and its x goes back to matching all', () => {
    const onChange = vi.fn()
    render(<FilterBar board={board} filters={{ ...two, labelJoin: 'or' }} onChange={onChange} />)
    const remove = screen.getByRole('button', { name: 'Remove Any of these labels filter' })
    const bug = screen.getByRole('button', { name: 'Remove Bug filter' })
    expect(remove.compareDocumentPosition(bug) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(remove)
    const next = onChange.mock.calls.at(-1)![0] as FilterState
    expect(next).not.toHaveProperty('labelJoin')
    expect(next.labelIds).toEqual([1, 2])
  })

  it('clicking the chip body opens the Label editor', () => {
    const onEditChip = vi.fn()
    render(<FilterBar board={board} filters={{ ...two, labelJoin: 'or' }} onChange={vi.fn()} onEditChip={onEditChip} />)
    fireEvent.click(screen.getByRole('button', { name: /^(?!Remove).*Any of these labels/ }))
    expect(onEditChip).toHaveBeenCalledWith('label', expect.any(HTMLElement), 'label-join')
  })

  it('is absent for All, and for Any with a single label', () => {
    const { rerender } = render(<FilterBar board={board} filters={two} onChange={vi.fn()} />)
    expect(screen.queryByText('Any of these labels')).toBeNull()
    rerender(<FilterBar board={board} filters={{ ...EMPTY_FILTER, labelIds: [1], labelJoin: 'or' }} onChange={vi.fn()} />)
    expect(screen.queryByText('Any of these labels')).toBeNull()
  })
})
