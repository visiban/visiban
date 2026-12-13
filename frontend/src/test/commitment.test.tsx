import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { inProgressCount, resolveCommitmentColumn } from '../utils/commitment'
import CommitmentGlyph from '../components/Board/CommitmentGlyph'
import type { Card, Column } from '../types'

const col = (id: number, position: number, extra: Partial<Column> = {}) =>
  ({ id, uid: `c${id}`, name: `Col ${id}`, position, is_done: false, ...extra }) as Column
const card = (id: number, column: number, archived_at: string | null = null) =>
  ({ id, column, archived_at }) as Pick<Card, 'column' | 'archived_at'>

// Backlog(0), Doing(1), Review(2), Done(3, done), Shipped(4)
const columns = [col(1, 0), col(2, 1), col(3, 2), col(4, 3, { is_done: true }), col(5, 4)]

describe('resolveCommitmentColumn', () => {
  it('returns the column for a live uid', () => {
    expect(resolveCommitmentColumn(columns, 'c2')?.id).toBe(2)
  })
  it('is null for an absent, empty, deleted or done uid', () => {
    expect(resolveCommitmentColumn(columns, null)).toBeNull()
    expect(resolveCommitmentColumn(columns, undefined)).toBeNull()
    expect(resolveCommitmentColumn(columns, '')).toBeNull()
    expect(resolveCommitmentColumn(columns, 'gone')).toBeNull()
    expect(resolveCommitmentColumn(columns, 'c4')).toBeNull()
  })
  it('is null for missing columns', () => {
    expect(resolveCommitmentColumn(null, 'c2')).toBeNull()
    expect(resolveCommitmentColumn([], 'c2')).toBeNull()
  })
})

describe('inProgressCount', () => {
  const cards = [card(1, 1), card(2, 2), card(3, 3), card(4, 4), card(5, 5)]
  it('counts cards at and past the column, not before it', () => {
    expect(inProgressCount(columns, cards, 'c2')).toBe(3) // Doing, Review, Shipped (Done is skipped)
    expect(inProgressCount(columns, cards, 'c3')).toBe(2) // Review, Shipped
    expect(inProgressCount(columns, cards, 'c1')).toBe(4)
  })
  it('skips done columns even when they sit mid-board', () => {
    // Done (position 3) sits between Review and Shipped; Shipped is not done.
    expect(inProgressCount(columns, [card(1, 4), card(2, 5)], 'c2')).toBe(1)
  })
  it('uses position, not array order', () => {
    const shuffled = [columns[2], columns[0], columns[1], columns[3], columns[4]]
    expect(inProgressCount(shuffled, cards, 'c2')).toBe(3)
  })
  it('is positional (#2985): a card that reached the point and moved back is not counted', () => {
    // Card 1 once sat in Review (past the point) and was dragged back to Backlog: the server's age
    // keeps counting it, the board's "N in progress" does not. Documented in flow-metrics.md.
    expect(inProgressCount(columns, [card(1, 1), card(2, 3)], 'c2')).toBe(1)
  })
  it('skips archived cards', () => {
    expect(inProgressCount(columns, [card(1, 2), card(2, 2, '2026-01-01T00:00:00Z')], 'c2')).toBe(1)
  })
  it('counts a card in a split stage once (card.column is the stage)', () => {
    const split = [col(1, 0), col(2, 1, { sub_columns: [{}, {}] as Column['sub_columns'] })]
    expect(inProgressCount(split, [card(1, 2), card(2, 2)], 'c2')).toBe(2)
  })
  it('is 0 when no card is in progress, and null when unresolved', () => {
    expect(inProgressCount(columns, [card(1, 1), card(2, 4)], 'c3')).toBe(0)
    expect(inProgressCount(columns, cards, null)).toBeNull()
    expect(inProgressCount(columns, cards, 'gone')).toBeNull()
    expect(inProgressCount(columns, cards, 'c4')).toBeNull()
  })
  it('handles empty or missing arrays', () => {
    expect(inProgressCount(columns, [], 'c2')).toBe(0)
    expect(inProgressCount(columns, undefined, 'c2')).toBe(0)
    expect(inProgressCount([], cards, 'c2')).toBeNull()
    expect(inProgressCount(undefined, cards, 'c2')).toBeNull()
  })
})

describe('CommitmentGlyph', () => {
  it('is a decorative 14px svg by default', () => {
    const { getByTestId } = render(<CommitmentGlyph />)
    const svg = getByTestId('commitment-glyph')
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.getAttribute('width')).toBe('14')
  })
  it('takes a size and className', () => {
    const { getByTestId } = render(<CommitmentGlyph size={20} className="text-primary" />)
    const svg = getByTestId('commitment-glyph')
    expect(svg.getAttribute('height')).toBe('20')
    expect(svg.getAttribute('class')).toBe('text-primary')
  })
})
