import { describe, it, expect } from 'vitest'
import {
  dueRangeLabel,
  isDueRangeActive,
  isDueRangeInverted,
  isIsoDate,
  matchesDueRange,
  parseDueRangeParams,
  sanitizeDueRange,
} from '../utils/dueRangeFilter'
import { filterCards, hasActiveClientFilters } from '../utils/filterCards'
import { EMPTY_FILTER, countActiveFilters } from '../components/Board/FilterBar'
import { buildFilterChips, chipRowId } from '../components/Board/filterChips'
import type { Card } from '../types'

const card = (id: number, due_date: string | null) => ({ id, due_date, title: `c${id}`, description: '', assignee: null, labels: [], priority: 'medium', column: 1, archived_at: null, custom_field_values: [] }) as unknown as Card

describe('#2742 due range — pure helpers', () => {
  it('accepts only real YYYY-MM-DD dates', () => {
    expect(isIsoDate('2026-03-01')).toBe(true)
    expect(isIsoDate('2026-02-30')).toBe(false)
    expect(isIsoDate('20260301')).toBe(false)
    expect(isIsoDate('2026-3-1')).toBe(false)
    expect(isIsoDate(20260301)).toBe(false)
  })

  it('sanitizes bound by bound and drops an empty range', () => {
    expect(sanitizeDueRange({ from: '2026-03-01', to: 'nope' })).toEqual({ from: '2026-03-01' })
    expect(sanitizeDueRange({ to: '2026-03-31', extra: 1 })).toEqual({ to: '2026-03-31' })
    expect(sanitizeDueRange({})).toBeUndefined()
    expect(sanitizeDueRange({ from: '' })).toBeUndefined()
    expect(sanitizeDueRange(null)).toBeUndefined()
    expect(sanitizeDueRange(['2026-03-01'])).toBeUndefined()
    expect(sanitizeDueRange('2026-03-01')).toBeUndefined()
  })

  it('matches inclusive bounds, open ends, and never a card without a due date', () => {
    const r = { from: '2026-03-01', to: '2026-03-31' }
    expect(matchesDueRange('2026-03-01', r)).toBe(true)
    expect(matchesDueRange('2026-03-31', r)).toBe(true)
    expect(matchesDueRange('2026-02-28', r)).toBe(false)
    expect(matchesDueRange('2026-04-01', r)).toBe(false)
    expect(matchesDueRange(null, r)).toBe(false)
    expect(matchesDueRange('2030-01-01', { from: '2026-03-01' })).toBe(true)
    expect(matchesDueRange('2020-01-01', { to: '2026-03-31' })).toBe(true)
    expect(matchesDueRange(null, undefined)).toBe(true)
    expect(matchesDueRange('2026-03-15', { from: '2026-03-31', to: '2026-03-01' })).toBe(false)
  })

  it('labels each range shape and flags an inverted one', () => {
    expect(dueRangeLabel({ from: '2026-03-01', to: '2026-03-31' })).toBe('Mar 1, 2026 – Mar 31, 2026')
    expect(dueRangeLabel({ from: '2026-03-01' })).toBe('From Mar 1, 2026')
    expect(dueRangeLabel({ to: '2026-03-31' })).toBe('Until Mar 31, 2026')
    expect(dueRangeLabel(undefined)).toBeNull()
    expect(isDueRangeInverted({ from: '2026-03-31', to: '2026-03-01' })).toBe(true)
    expect(isDueRangeInverted({ from: '2026-03-01' })).toBe(false)
    expect(isDueRangeActive({})).toBe(false)
  })

  it('parses the f_due_from / f_due_to URL params defensively', () => {
    expect(parseDueRangeParams('2026-03-01', null)).toEqual({ from: '2026-03-01' })
    expect(parseDueRangeParams('bad', '2026-03-31')).toEqual({ to: '2026-03-31' })
    expect(parseDueRangeParams(null, null)).toBeUndefined()
  })
})

describe('#2742 due range — wired into the filter', () => {
  const filters = { ...EMPTY_FILTER, dueRange: { from: '2026-03-01', to: '2026-03-31' } }

  it('counts as an active filter everywhere', () => {
    expect(hasActiveClientFilters(filters)).toBe(true)
    expect(countActiveFilters(filters)).toBe(1)
    expect(hasActiveClientFilters(EMPTY_FILTER)).toBe(false)
  })

  it('filterCards keeps only cards due inside the range', () => {
    const cards = [card(1, '2026-03-10'), card(2, '2026-04-10'), card(3, null)]
    expect(filterCards(cards, filters, null, '2026-03-05')).toEqual([1])
  })

  it('has a dismissible chip on the Due date row', () => {
    let next: unknown = null
    const board = { cards: [], members: [], labels: [], custom_field_definitions: [], swimlanes: [], columns: [] } as never
    const chips = buildFilterChips(board, filters, (f) => { next = f }, 'MM/DD/YYYY')
    const chip = chips.find((c) => c.key === 'due:range')
    expect(chip?.label).toBe('Due Mar 1, 2026 – Mar 31, 2026')
    expect(chipRowId('due:range')).toBe('dueDate')
    chip?.onDismiss()
    expect(next).not.toHaveProperty('dueRange')
  })
})
