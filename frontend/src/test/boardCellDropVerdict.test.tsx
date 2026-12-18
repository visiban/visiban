import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import BoardCell from '../components/Board/BoardCell'
import type { Card, Column, Swimlane } from '../types'
import type { TrippedLimit } from '../utils/placementLimits'

// Drop feedback (#1150, #2326): a card drag over a cell whose limit the drop
// would trip takes the warning treatment and writes the limit out (WCAG 1.4.1);
// an open target takes the selection treatment and shows a placeholder.

const dnd = vi.hoisted(() => ({ isOver: true, active: { id: '7' } as { id: string; rect?: { current: { initial: { height: number } } } } | null }))

vi.mock('@dnd-kit/core', () => ({
  useDroppable: () => ({ setNodeRef: () => {}, isOver: dnd.isOver }),
}))

// The cell takes the drag as a prop (#2945); these tests keep driving it through `dnd.active`.
const dragOf = (a: { id: string; rect?: { current: { initial: { height: number } } } } | null) =>
  a ? { cardId: /^(swim|col):/.test(a.id) ? null : Number(a.id), height: a.rect?.current?.initial?.height ?? 40 } : null


vi.mock('@dnd-kit/sortable', () => ({
  SortableContext: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  verticalListSortingStrategy: {},
  rectSortingStrategy: {},
}))

vi.mock('../api/cards', () => ({ createCard: vi.fn() }))
vi.mock('../components/Card/CardItem', () => ({ default: () => <div /> }))

const column: Column = { id: 10, uid: 'c10', name: 'Ready', position: 0, color: '#000000', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null }
const swimlane: Swimlane = { id: 20, uid: 's20', name: 'Payouts', position: 0, color: '#000000', is_collapsed: false, created_at: '', wip_limit: 5, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null }

const tripped = (mode: 'hard' | 'block'): TrippedLimit => ({ scope: 'swimlane', kind: 'wip', mode, name: 'Payouts', current: 5, limit: 5, cardWeight: 1 })

function renderCell(forecast?: TrippedLimit, getEntryCriteria?: () => string[]) {
  return render(
    <BoardCell
      column={column} swimlane={swimlane} cards={[]} boardId={1} canEdit closeEditorOnEnter={false}
      filteredCardIds={null} selectedCardIds={new Set()} onToggleCardSelection={vi.fn()}
      onCardClick={vi.fn()} onCardAdded={vi.fn()}
      forecast={forecast} getEntryCriteria={getEntryCriteria} drag={dragOf(dnd.active)} dragOverId={dnd.isOver ? 'cell:10:20' : null}
    />,
  )
}

describe('BoardCell drop verdict (#1150)', () => {
  it('a predicted entry-requirement refusal shows its verdict and no policy criteria pill (#2656, #1101)', () => {
    const entry: TrippedLimit = { scope: 'column', kind: 'entry', mode: 'block', name: 'Ready', current: 2, limit: 2, cardWeight: 1 }
    const criteria = vi.fn(() => ['Has an owner'])
    renderCell(entry, criteria)
    expect(screen.getByTestId('cell-drop-blocked')).toBeInTheDocument()
    expect(screen.queryByTestId('cell-drop-entry-criteria')).not.toBeInTheDocument()
    expect(criteria).not.toHaveBeenCalled()
  })

  it('gives a blocked target the warning treatment and names the limit (#2326)', () => {
    const { container } = renderCell(tripped('block'))
    expect(screen.getByTestId('cell-drop-blocked')).toHaveTextContent('WIP limit 5/5 · Payouts')
    expect(screen.getByTestId('cell-drop-blocked').querySelector('[data-status-icon="warning"]')).not.toBeNull()
    expect(screen.getByTestId('cell-drop-blocked')).toHaveAttribute('aria-hidden', 'true')
    // An opaque pill, legible over the card beneath it; warning text, never danger.
    expect(screen.getByTestId('cell-drop-blocked').className).toContain('bg-canvas')
    expect(screen.getByTestId('cell-drop-blocked').className).toContain('text-warning-on-tint')
    expect(screen.getByTestId('cell-drop-blocked').className).not.toContain('text-danger')
    const cell = container.querySelector('[data-board-cell]') as HTMLElement
    expect(cell.className).toContain('border-warning')
    expect(cell.className).toContain('bg-warning/20')
    expect(cell.className).toContain('border-dashed')
    expect(cell.className).not.toContain('ring-danger-emphasis')
    expect(cell.className).not.toContain('bg-primary/20')
    // The empty slot follows the warning edge and is not a landing placeholder.
    expect(container.querySelector('.border-warning.h-10')).not.toBeNull()
    expect(screen.queryByTestId('cell-drop-placeholder')).toBeNull()
  })

  it('draws the idle empty-cell slot with the 3:1 boundary token (#2505)', () => {
    dnd.isOver = false // a drag is active but the pointer is elsewhere: the slot is neither open nor blocked
    try {
      const { container } = renderCell()
      const slot = container.querySelector('[aria-hidden="true"].h-10') as HTMLElement
      expect(slot).not.toBeNull()
      expect(slot).toHaveClass('border-dashed', 'border-line-boundary')
      expect(slot).not.toHaveClass('border-line-strong')
    } finally {
      dnd.isOver = true // restore the shared default even when an assertion fails
    }
  })

  it('uses the hard glyph for a hard limit', () => {
    renderCell(tripped('hard'))
    expect(screen.getByTestId('cell-drop-blocked')).toHaveTextContent('WIP limit 5/5 · Payouts')
    expect(screen.getByTestId('cell-drop-blocked').querySelector('[data-status-icon="blocked"]')).not.toBeNull()
  })

  it('gives an open target the selection treatment and a placeholder (#2326)', () => {
    const { container } = renderCell(undefined)
    expect(screen.queryByTestId('cell-drop-blocked')).toBeNull()
    const cell = container.querySelector('[data-board-cell]') as HTMLElement
    expect(cell.className).toContain('bg-primary/20')
    expect(cell.className).toContain('border-dashed')
    expect(cell.className).toContain('border-info')
    expect(cell.className).not.toContain('border-warning')
    expect(screen.getByTestId('cell-drop-placeholder').className).toContain('border-info')
  })

  it('ignores a column or swimlane drag', () => {
    dnd.active = { id: 'swim:20' }
    try {
      const { container } = renderCell(tripped('block'))
      expect(screen.queryByTestId('cell-drop-blocked')).toBeNull()
      expect((container.querySelector('[data-board-cell]') as HTMLElement).className).not.toContain('bg-warning')
    } finally {
      dnd.active = { id: '7' }
    }
  })
})

// Ambient forecast (#2930): from drag start, before any hover, a cell the
// forecast says will refuse the card takes a quiet warning fill and a short chip.
describe('BoardCell ambient drop forecast (#2930)', () => {
  const ambient = (forecast?: TrippedLimit) => {
    dnd.isOver = false
    try {
      return renderCell(forecast)
    } finally {
      dnd.isOver = true
    }
  }
  const cellOf = (container: HTMLElement) => container.querySelector('[data-board-cell]') as HTMLElement

  it('marks a refusing cell the pointer is not over: quiet fill, short chip, no dashed edge', () => {
    const { container } = ambient(tripped('block'))
    const chip = screen.getByTestId('cell-drop-blocked')
    expect(chip).toHaveAttribute('data-forecast', 'ahead')
    expect(chip).toHaveTextContent('WIP 5/5')
    expect(chip.querySelector('[data-status-icon="warning"]')).not.toBeNull()
    expect(chip).not.toHaveTextContent('Payouts')
    expect(chip).toHaveAttribute('aria-hidden', 'true')
    expect(chip.className).toContain('bg-canvas')
    expect(chip.className).toContain('text-warning-on-tint')
    const cell = cellOf(container)
    expect(cell.className).toContain('bg-warning/10')
    expect(cell.className).toContain('border-transparent')
    expect(cell.className).toContain('motion-reduce:transition-none')
    // At rest, not dashed (the hover-only `hover:border-dashed` of an empty addable cell aside).
    expect(cell.classList.contains('border-dashed')).toBe(false)
    expect(cell.className).not.toContain('bg-warning/20')
    // Not dimmed: dimming reads as disabled.
    expect(cell.className).not.toMatch(/opacity-/)
  })

  it('uses the hard glyph for a hard refusal', () => {
    ambient(tripped('hard'))
    expect(screen.getByTestId('cell-drop-blocked')).toHaveTextContent('WIP 5/5')
    expect(screen.getByTestId('cell-drop-blocked').querySelector('[data-status-icon="blocked"]')).not.toBeNull()
  })

  it('hover replaces the ambient chip with the full label in the same slot', () => {
    renderCell(tripped('block'))
    const chip = screen.getByTestId('cell-drop-blocked')
    expect(chip).not.toHaveAttribute('data-forecast')
    expect(chip).toHaveTextContent('WIP limit 5/5 · Payouts')
    expect(chip.querySelector('[data-status-icon="warning"]')).not.toBeNull()
    expect(screen.getAllByTestId('cell-drop-blocked')).toHaveLength(1)
  })

  it('an open cell (no forecast entry) shows nothing ambient: absent input is not a denial', () => {
    const { container } = ambient(undefined)
    expect(screen.queryByTestId('cell-drop-blocked')).toBeNull()
    const cell = cellOf(container)
    expect(cell.className).toContain('bg-canvas')
    expect(cell.className).not.toContain('bg-warning')
  })

  it('shows nothing once no card is in hand, even with a stale forecast', () => {
    const before = dnd.active
    dnd.active = null
    try {
      ambient(tripped('block'))
      expect(screen.queryByTestId('cell-drop-blocked')).toBeNull()
    } finally {
      dnd.active = before
    }
  })
})

describe('BoardCell entry criteria drop message (#1101)', () => {
  const renderWithCriteria = (
    getEntryCriteria: (cardId: number, col: Column) => string[],
    forecast?: TrippedLimit,
  ) => render(
    <BoardCell
      column={column} swimlane={swimlane} cards={[]} boardId={1} canEdit closeEditorOnEnter={false}
      filteredCardIds={null} selectedCardIds={new Set()} onToggleCardSelection={vi.fn()}
      onCardClick={vi.fn()} onCardAdded={vi.fn()}
      forecast={forecast} getEntryCriteria={getEntryCriteria} drag={dragOf(dnd.active)} dragOverId={dnd.isOver ? 'cell:10:20' : null}
    />,
  )

  it('lists the entry criteria while a card is over the cell', () => {
    const criteria = vi.fn(() => ['Has an owner', 'Tests pass'])
    renderWithCriteria(criteria, undefined)
    expect(criteria).toHaveBeenCalledWith(7, column)
    const pill = screen.getByTestId('cell-drop-entry-criteria')
    expect(pill).toHaveTextContent('Entry: Has an owner · Tests pass')
    // The drag live region reads them; the pill is visual only.
    expect(pill).toHaveAttribute('aria-hidden', 'true')
  })

  it('a blocked cell shows only its verdict', () => {
    const criteria = vi.fn(() => ['Has an owner'])
    renderWithCriteria(criteria, tripped('block'))
    expect(screen.queryByTestId('cell-drop-entry-criteria')).not.toBeInTheDocument()
    expect(screen.getByTestId('cell-drop-blocked')).toBeInTheDocument()
  })

  it('shows nothing for a column without criteria', () => {
    renderWithCriteria(() => [], undefined)
    expect(screen.queryByTestId('cell-drop-entry-criteria')).not.toBeInTheDocument()
  })
})

describe('BoardCell populated drop target (#2326, #2320)', () => {
  const cards = [{ id: 1, column: 10, swimlane: 20, position: 0, title: 'One' }] as unknown as Card[]
  const renderPopulated = () => render(
    <BoardCell
      column={column} swimlane={swimlane} cards={cards} boardId={1} canEdit closeEditorOnEnter={false}
      filteredCardIds={null} selectedCardIds={new Set()} onToggleCardSelection={vi.fn()}
      onCardClick={vi.fn()} onCardAdded={vi.fn()} drag={dragOf(dnd.active)} dragOverId={dnd.isOver ? 'cell:10:20' : null}
    />,
  )

  it('shows the placeholder after the last card, as tall as the lifted card', () => {
    dnd.active = { id: '7', rect: { current: { initial: { height: 92 } } } }
    renderPopulated()
    const placeholder = screen.getByTestId('cell-drop-placeholder')
    expect(placeholder).toHaveAttribute('aria-hidden', 'true')
    expect(placeholder.style.height).toBe('92px')
    expect(placeholder.className).toContain('bg-primary/40')
    dnd.active = { id: '7' }
  })

  it('falls back to 40px when the lifted card has no measured rect', () => {
    renderPopulated()
    expect(screen.getByTestId('cell-drop-placeholder').style.height).toBe('40px')
  })

  it('keeps the add button focusable during a drag: transparent, never invisible (#2320)', () => {
    renderPopulated()
    const btn = screen.getByRole('button', { name: 'Add card to Ready in Payouts' })
    expect(btn.className).toContain('opacity-0')
    expect(btn.className).not.toContain('invisible')
  })
})

// #3174: the chips read the viewer's own override right for the card in hand (CellDrag.canOverride). A Member
// who may not override a Block column is never told "can override"; absent means no.
describe('BoardCell chips follow the viewer\'s override right (#3174)', () => {
  const one: TrippedLimit = { scope: 'column', kind: 'entry', mode: 'block', name: 'Ready', current: 1, limit: 2, cardWeight: 1, fields: ['Design link'] }
  const two: TrippedLimit = { scope: 'column', kind: 'entry', mode: 'block', name: 'Ready', current: 2, limit: 2, cardWeight: 1, fields: ['Design link', 'Estimate'] }
  const renderAs = (forecast: TrippedLimit, over: boolean, canOverride?: boolean) => render(
    <BoardCell
      column={column} swimlane={swimlane} cards={[]} boardId={1} canEdit closeEditorOnEnter={false}
      filteredCardIds={null} selectedCardIds={new Set()} onToggleCardSelection={vi.fn()}
      onCardClick={vi.fn()} onCardAdded={vi.fn()}
      forecast={forecast} drag={{ cardId: 7, height: 40, ...(canOverride === undefined ? {} : { canOverride }) }} dragOverId={over ? 'cell:10:20' : null}
    />,
  )

  it.each([false, undefined])('a viewer who cannot override (canOverride=%s) never sees override wording', (canOverride) => {
    const { unmount } = renderAs(two, false, canOverride)
    expect(screen.getByTestId('cell-drop-blocked')).toHaveTextContent('Will refuse: 2 unmet')
    expect(screen.getByTestId('cell-drop-blocked')).toHaveAttribute('title', 'Will refuse: needs Design link, Estimate · Ready')
    unmount()
    renderAs(one, true, canOverride)
    // The hover chip names the one unmet field in the verdict wording.
    expect(screen.getByTestId('cell-drop-blocked')).toHaveTextContent('Will refuse: needs Design link')
    expect(screen.getByTestId('cell-drop-blocked').textContent).not.toMatch(/overrid/)
    expect(screen.getByTestId('cell-drop-blocked')).toHaveAttribute('title', 'Will refuse: needs Design link · Ready')
  })

  it('a viewer who can override sees it on the ambient and the hover chip', () => {
    const { unmount } = renderAs(two, false, true)
    expect(screen.getByTestId('cell-drop-blocked')).toHaveTextContent('2 unmet, can override')
    unmount()
    renderAs(one, true, true)
    expect(screen.getByTestId('cell-drop-blocked')).toHaveTextContent('Will refuse unless overridden: needs Design link')

  })

  it('the hover chip counts when more than one field is unmet, and the tooltip lists them', () => {
    renderAs(two, true, false)
    expect(screen.getByTestId('cell-drop-blocked')).toHaveTextContent('Will refuse: 2 unmet')
    expect(screen.getByTestId('cell-drop-blocked')).toHaveAttribute('title', 'Will refuse: needs Design link, Estimate · Ready')
  })
})
