import { describe, it, expect, vi, afterEach } from 'vitest'
import { cardShowChips, parseShowChip, parseShowChips, serializeShowChips, showChipCardIds, showChipCounts, showChipList, showChipWords, toggleShowChip } from '../utils/showChips'
import { staleCountsByColumn } from '../utils/columnStaleCount'
import { buildCardStatusLine, formatShortMonthDay } from '../utils/cardStatusLine'

const NOW = Date.parse('2026-06-15T12:00:00Z')
const columns = [{ id: 1, is_done: false }, { id: 2, is_done: true }]
const c = (o: Partial<{ id: number; column: number; due_date: string | null; is_stale: boolean; archived_at: string | null }> = {}) =>
  ({ id: 1, column: 1, due_date: null, is_stale: false, archived_at: null, ...o })

describe('show chips (#2272)', () => {
  afterEach(() => { vi.useRealTimers() })

  it('parses the URL param and falls back to all', () => {
    expect(parseShowChip('overdue')).toBe('overdue')
    expect(parseShowChip('due_soon')).toBe('due_soon')
    expect(parseShowChip('stale')).toBe('stale')
    expect(parseShowChip(null)).toBe('all')
    expect(parseShowChip('nope')).toBe('all')
  })

  it('lists every chip that keeps a card: its date chip, and Stale on its own (#3672)', () => {
    expect(cardShowChips(c({ due_date: '2026-06-01', is_stale: true }), false, NOW)).toEqual(['overdue', 'stale'])
    expect(cardShowChips(c({ due_date: '2026-06-16', is_stale: true }), false, NOW)).toEqual(['stale', 'due_soon'])
    expect(cardShowChips(c({ is_stale: true }), false, NOW)).toEqual(['stale'])
    expect(cardShowChips(c({ is_stale: true }), true, NOW)).toEqual([])
    expect(cardShowChips(c({ due_date: '2026-09-01' }), false, NOW)).toEqual([])
  })

  it('counts a stale card that is also overdue or due soon under Stale too, once in the union (#3672)', () => {
    const cards = [
      c({ id: 1, due_date: '2026-06-01', is_stale: true }),
      c({ id: 2, due_date: '2026-06-16', is_stale: true }),
      c({ id: 3, is_stale: true }),
    ]
    expect(showChipCounts(cards, columns, NOW)).toEqual({ all: 3, overdue: 1, stale: 3, due_soon: 1 })
    expect([...showChipCardIds(cards, columns, 'stale', NOW)]).toEqual([1, 2, 3])
    // Two chips on: each card once, although the chip counts add up to more.
    expect([...showChipCardIds(cards, columns, ['overdue', 'stale'], NOW)]).toEqual([1, 2, 3])
    expect([...showChipCardIds(cards, columns, ['stale', 'due_soon'], NOW)]).toEqual([1, 2, 3])
  })

  it('the Stale chip count equals the column header counts added up (#3672)', () => {
    const cards = [
      c({ id: 1, due_date: '2026-06-01', is_stale: true }), c({ id: 2, due_date: '2026-06-16', is_stale: true }),
      c({ id: 3, is_stale: true }), c({ id: 4, is_stale: true, column: 2 }),
      c({ id: 5, is_stale: true, archived_at: '2026-06-01T00:00:00Z' }),
    ]
    const headers = [...staleCountsByColumn(cards, columns, showChipCardIds(cards, columns, 'stale', NOW)).values()]
    expect(headers).toEqual([{ total: 3, shown: 3 }])
    expect(showChipCounts(cards, columns, NOW).stale).toBe(3)
  })

  it('counts the whole board without archived cards', () => {
    const cards = [
      c({ id: 1, due_date: '2026-06-01' }), c({ id: 2, due_date: '2026-06-16' }), c({ id: 3, is_stale: true }),
      c({ id: 4 }), c({ id: 5, is_stale: true, column: 2 }), c({ id: 6, due_date: '2026-06-01', archived_at: '2026-06-01T00:00:00Z' }),
    ]
    expect(showChipCounts(cards, columns, NOW)).toEqual({ all: 5, overdue: 1, stale: 1, due_soon: 1 })
  })

  it('returns the ids a chip keeps', () => {
    const cards = [c({ id: 1, due_date: '2026-06-01' }), c({ id: 2 }), c({ id: 3, due_date: '2026-06-01' })]
    expect([...showChipCardIds(cards, columns, 'overdue', NOW)]).toEqual([1, 3])
  })
})

describe('buildCardStatusLine (#2272)', () => {
  it('formats the short month and day without a timezone shift, and passes through a bad date', () => {
    expect(formatShortMonthDay('2026-11-12')).toBe('Nov 12')
    expect(formatShortMonthDay('garbage')).toBe('garbage')
  })

  it('words overdue, due soon and stale, long and short', () => {
    expect(buildCardStatusLine({ kind: 'overdue', dueDate: '2026-11-12', dueLabel: 'Due 11/12/2026', idleDays: 0 }))
      .toMatchObject({ text: 'Overdue Nov 12', shortText: 'Overdue' })
    expect(buildCardStatusLine({ kind: 'overdue', dueDate: null, dueLabel: null, idleDays: 0 }).text).toBe('Overdue')
    expect(buildCardStatusLine({ kind: 'due-soon', dueDate: '2026-11-18', dueLabel: 'Due in 3 days', idleDays: 0 }))
      .toMatchObject({ text: 'Due in 3 days', shortText: 'Due soon' })
    expect(buildCardStatusLine({ kind: 'due-soon', dueDate: null, dueLabel: null, idleDays: 0 }).text).toBe('Due soon')
    expect(buildCardStatusLine({ kind: 'stale', dueDate: null, dueLabel: null, idleDays: 39 }))
      .toMatchObject({ text: 'Stale 39d', shortText: '39d', shortSrPrefix: 'Stale ' })
    expect(buildCardStatusLine({ kind: 'stale', dueDate: null, dueLabel: null, idleDays: 0 }))
      .toMatchObject({ text: 'Stale', shortText: 'Stale', shortSrPrefix: '' })
  })
})

describe('multi-select Show chips (#2934)', () => {
  it('parses a comma list in toolbar order, de-duplicated, ignoring unknown values and Children mode', () => {
    expect(parseShowChips(null)).toEqual([])
    expect(parseShowChips('')).toEqual([])
    expect(parseShowChips('overdue')).toEqual(['overdue'])
    expect(parseShowChips('stale,overdue')).toEqual(['overdue', 'stale'])
    expect(parseShowChips('due_soon, stale,overdue,stale')).toEqual(['overdue', 'stale', 'due_soon'])
    expect(parseShowChips('children')).toEqual([])
    expect(parseShowChips('bogus,stale')).toEqual(['stale'])
    // the #2272 single-value reader keeps working, and reads a list as its first chip
    expect(parseShowChip('stale')).toBe('stale')
    expect(parseShowChip('stale,overdue')).toBe('overdue')
    expect(parseShowChip('children')).toBe('all')
  })

  it('serializes one chip as the single #2272 value, several as a list, none as null', () => {
    expect(serializeShowChips([])).toBeNull()
    expect(serializeShowChips('all')).toBeNull()
    expect(serializeShowChips('overdue')).toBe('overdue')
    expect(serializeShowChips(['stale', 'overdue'])).toBe('overdue,stale')
    expect(parseShowChips(serializeShowChips(['due_soon', 'overdue']))).toEqual(['overdue', 'due_soon'])
  })

  it('toggles one chip and keeps the rest', () => {
    expect(toggleShowChip([], 'stale')).toEqual(['stale'])
    expect(toggleShowChip(['stale'], 'overdue')).toEqual(['overdue', 'stale'])
    expect(toggleShowChip(['overdue', 'stale'], 'overdue')).toEqual(['stale'])
    expect(toggleShowChip('due_soon', 'due_soon')).toEqual([])
    expect(toggleShowChip('all', 'overdue')).toEqual(['overdue'])
  })

  it('names the chips that are on', () => {
    expect(showChipList('all')).toEqual([])
    expect(showChipList(undefined)).toEqual([])
    expect(showChipWords([])).toBe('')
    expect(showChipWords(['stale'])).toBe('stale')
    expect(showChipWords(['stale', 'overdue'])).toBe('overdue or stale')
    expect(showChipWords(['due_soon', 'stale', 'overdue'])).toBe('overdue, stale or due soon')
  })

  it('keeps the union of the chips that are on: every combination', () => {
    // one card per chip (overdue, due soon, stale), one on-track card, one stale card in a done column
    const cards = [
      { id: 1, column: 1, due_date: '2026-01-01', is_stale: false },
      { id: 2, column: 1, due_date: '2026-06-16', is_stale: false },
      { id: 3, column: 1, due_date: null, is_stale: true },
      { id: 4, column: 1, due_date: null, is_stale: false },
      { id: 5, column: 2, due_date: null, is_stale: true },
    ]
    const cols = [{ id: 1, is_done: false }, { id: 2, is_done: true }]
    const now = Date.parse('2026-06-15T12:00:00Z')
    const ids = (on: Parameters<typeof showChipCardIds>[2]) => [...showChipCardIds(cards, cols, on, now)].sort()
    expect(ids('overdue')).toEqual([1])
    expect(ids(['due_soon'])).toEqual([2])
    expect(ids(['stale'])).toEqual([3])
    expect(ids(['overdue', 'stale'])).toEqual([1, 3])
    expect(ids(['overdue', 'due_soon'])).toEqual([1, 2])
    expect(ids(['stale', 'due_soon'])).toEqual([2, 3])
    expect(ids(['overdue', 'stale', 'due_soon'])).toEqual([1, 2, 3])
    expect(ids([])).toEqual([])
  })
})
