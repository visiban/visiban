import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import ColumnHeader from '../components/Board/ColumnHeader'
import { columnHeaderMarks } from '../utils/columnHeaderMarks'
import type { Column, CustomFieldDefinition } from '../types'

// #3659: at a coarse pointer a column header draws every mark (commitment glyph, stale count, threshold pill, entry
// marker) on its own 44px line, so none competes with "+" or the name. The geometry is measured in
// e2e/column-header-touch-controls-3659.spec.ts; this covers the structure.
vi.mock('../api/boards', () => ({ updateColumn: vi.fn() }))

const amount = { id: 1, uid: 'amt', name: 'Amount', field_type: 'number', field_set: null } as CustomFieldDefinition
const column = (over: Partial<Column> = {}): Column => ({
  id: 2, uid: 'c2', name: 'Review', position: 1, color: '#3B82F6', wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null, entry_enforcement: null, entry_requirements: [],
  staleness_source: 'board', effective_staleness_threshold_days: 14, ...over,
} as Column)
const ENTRY: Partial<Column> = {
  entry_enforcement: 'block',
  entry_requirements: [{ uid: 'r1', field_uid: 'amt', field_set_uid: null, operator: 'gt', operand: '1', position: 0 }],
}

function stubPointer(coarse: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: coarse && query === '(pointer: coarse)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia
}
function header(over: Partial<React.ComponentProps<typeof ColumnHeader>> = {}) {
  return render(
    <ColumnHeader
      column={column({ ...ENTRY, staleness_source: 'column' })} cards={[]} boardId={1} isAdmin onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()}
      collapsed={false} onToggleCollapse={vi.fn()} swimlanes={[]} customFieldDefinitions={[amount]} customFieldSets={[]}
      boardStalenessDays={7} onAddCard={vi.fn()} entryUnmet={2} onShowColumnUnmet={vi.fn()} staleCount={{ total: 3, shown: 3 }} isCommitmentPoint
      {...over}
    />,
  )
}
const MARKS = ['commitment-glyph-button', 'column-stale-count-button', 'column-stale-pill', 'column-entry-line']

afterEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined })
})

describe('ColumnHeader touch line (#3659)', () => {
  it('coarse: every mark is on the touch line, in order, and the name\'s line keeps only the name, the count and "+"', () => {
    stubPointer(true)
    header()
    const line = screen.getByTestId('column-touch-line')
    expect(Array.from(line.querySelectorAll('[data-testid]')).map((n) => n.getAttribute('data-testid')).filter((id) => MARKS.includes(id!))).toEqual(MARKS)
    const first = screen.getByTestId('column-header-line')
    for (const id of MARKS) expect(first).not.toContainElement(screen.getByTestId(id))
    expect(first).toContainElement(screen.getByTestId('column-add-card'))
    expect(first).toContainElement(screen.getByTestId('column-count'))
    // The sentence for assistive tech stays with the count.
    expect(screen.getByTestId('column-stats')).toHaveTextContent('Entry requirements: Block')
  })

  it('coarse: the marker is a 44px box around the 16px mark, a button only while cards are unmet', () => {
    stubPointer(true)
    const show = vi.fn()
    const { unmount } = header({ onShowColumnUnmet: show })
    const button = screen.getByRole('button', { name: "2 cards in Review don't meet entry requirements. Show them" })
    expect(button.className).toMatch(/\bw-11 h-11\b/)
    expect(button.className).not.toContain('before:')
    expect((button.firstElementChild as HTMLElement).className).toMatch(/\bw-4 h-4\b/)
    fireEvent.click(button)
    expect(show).toHaveBeenCalledTimes(1)
    unmount()
    header({ entryUnmet: 0 })
    const bare = screen.getByTestId('column-entry-line')
    expect(bare.tagName).toBe('SPAN')
    expect(bare).toHaveAttribute('aria-hidden', 'true')
    expect(bare.className).toMatch(/\bw-11 h-11\b/)
    expect(screen.getByTestId('column-touch-line')).toContainElement(bare)
  })

  it('coarse: no touch line in a header without a mark', () => {
    stubPointer(true)
    header({ column: column(), entryUnmet: 0, staleCount: undefined, isCommitmentPoint: false })
    expect(screen.queryByTestId('column-touch-line')).toBeNull()
  })

  it('fine: no touch line; the marker is the 16px button in the stats', () => {
    stubPointer(false)
    header()
    expect(screen.queryByTestId('column-touch-line')).toBeNull()
    const marker = screen.getByTestId('column-entry-line')
    expect(marker.className).toMatch(/\bw-4 h-4\b/)
    expect(screen.getByTestId('column-stats')).toContainElement(marker)
    for (const id of ['commitment-glyph-button', 'column-stale-pill']) expect(screen.getByTestId('column-header-line')).toContainElement(screen.getByTestId(id))
    expect(screen.getByTestId('column-stale-line')).toContainElement(screen.getByTestId('column-stale-count-button'))
  })
})

describe('columnHeaderMarks (#3659)', () => {
  const none = { rulesShown: false, entryUnmet: 0, hasStaleCount: false, isCommitmentPoint: false }
  it.each([
    ['nothing', column(), none, [false, false, false]],
    ['a custom threshold, rules hidden', column({ staleness_source: 'column' }), none, [false, false, false]],
    ['a custom threshold, rules shown', column({ staleness_source: 'column' }), { ...none, rulesShown: true }, [true, false, true]],
    ['never stale, rules shown', column({ staleness_source: 'never' }), { ...none, rulesShown: true }, [true, false, true]],
    ['a bare rule, rules hidden', column(ENTRY), none, [false, false, false]],
    ['a bare rule, rules shown', column(ENTRY), { ...none, rulesShown: true }, [false, true, true]],
    ['an unmet card, rules hidden', column(ENTRY), { ...none, entryUnmet: 1 }, [false, true, true]],
    ['an unmet count on a column with no rule', column(), { ...none, rulesShown: true, entryUnmet: 1 }, [false, false, false]],
    ['a stale count', column(), { ...none, hasStaleCount: true }, [false, false, true]],
    ['the commitment point', column(), { ...none, isCommitmentPoint: true }, [false, false, true]],
  ] as const)('%s', (_what, col, state, [stalePill, entryMarker, any]) => {
    expect(columnHeaderMarks(col, state)).toEqual({ stalePill, entryMarker, any })
  })
})
