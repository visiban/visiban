import { describe, it, expect } from 'vitest'
import { namesSummary, progressSummary } from '../components/Card/cardSectionSummary'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-17T12:00:00Z')
const columns = [
  { id: 10, name: 'Doing', is_done: false },
  { id: 11, name: 'Done', is_done: true },
]
const card = (o: Partial<Parameters<typeof progressSummary>[0]> = {}) => ({
  column: 10, is_stale: false, column_entered_at: new Date(NOW - 4 * DAY).toISOString(),
  last_moved_at: null, created_at: '2026-01-01T00:00:00Z', ...o,
})

describe('namesSummary (#3210)', () => {
  it('names up to two, then +N, and never repeats the count', () => {
    expect(namesSummary(['Figma mock'])).toBe('Figma mock')
    expect(namesSummary(['Figma mock', 'spec.pdf'])).toBe('Figma mock, spec.pdf')
    expect(namesSummary(['Figma mock', 'spec.pdf', 'Notes', 'More'])).toBe('Figma mock, spec.pdf +2')
  })
  it('is null for an empty list or blank names, so an empty section shows its count alone', () => {
    expect(namesSummary([])).toBeNull()
    expect(namesSummary(['  ', ''])).toBeNull()
    expect(namesSummary([' ', 'Kept'])).toBe('Kept')
  })
})

describe('progressSummary (#3210)', () => {
  it('says how long the card has been in its column', () => {
    expect(progressSummary(card(), columns, NOW)).toBe('4 days in Doing')
    expect(progressSummary(card({ column_entered_at: new Date(NOW - DAY - 1000).toISOString() }), columns, NOW)).toBe('1 day in Doing')
    expect(progressSummary(card({ column_entered_at: new Date(NOW - 1000).toISOString() }), columns, NOW)).toBe('Entered Doing today')
  })
  it('leads with Stale when the server says the card is stale', () => {
    expect(progressSummary(card({ is_stale: true, column_entered_at: new Date(NOW - 16 * DAY).toISOString() }), columns, NOW)).toBe('Stale · 16 days in Doing')
  })
  it('falls back to the last move, then creation, like the stale clock', () => {
    expect(progressSummary(card({ column_entered_at: null, last_moved_at: new Date(NOW - 2 * DAY).toISOString() }), columns, NOW)).toBe('2 days in Doing')
  })
  it('is null in a done column, for a planned child, for an unknown column, or an unreadable time', () => {
    expect(progressSummary(card({ column: 11 }), columns, NOW)).toBeNull()
    expect(progressSummary(card({ planned: true }), columns, NOW)).toBeNull()
    expect(progressSummary(card({ column: 99 }), columns, NOW)).toBeNull()
    expect(progressSummary(card({ column_entered_at: 'not a date' }), columns, NOW)).toBeNull()
  })
})
