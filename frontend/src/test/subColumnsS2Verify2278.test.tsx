import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { SortableContext } from '@dnd-kit/sortable'
import BoardCell from '../components/Board/BoardCell'
import ColumnHeader from '../components/Board/ColumnHeader'
import type { Card, Column, Swimlane } from '../types'

// #2278 S2 verification: sub-headers show counts, ONE WIP limit spans the sub-columns, and the divider renders
// in every lane. Complements boardCell.test.tsx / columnHeaderKeyboard.test.tsx, which pin the pieces singly.

vi.mock('@dnd-kit/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dnd-kit/core')>()),
  useDroppable: () => ({ setNodeRef: () => {}, isOver: false }),
  useDndContext: () => ({ active: null }),
}))
vi.mock('../api/cards', () => ({ createCard: vi.fn() }))
vi.mock('../api/boards', () => ({ updateColumn: vi.fn() }))
vi.mock('../components/Card/CardItem', () => ({
  default: ({ card }: { card: Card }) => <div data-testid={`card-${card.id}`} data-card-id={card.id}>{card.title}</div>,
}))

const stage: Column = {
  id: 10, uid: 'coluid000001', name: 'Build', position: 0, color: '#3B82F6', wip_limit: 4, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null,
  sub_columns: [{ id: 1, uid: 's1', position: 0, name: 'Doing' }, { id: 2, uid: 's2', position: 1, name: 'Ready' }],
} as Column
const lane = (id: number, name: string): Swimlane => ({ id, uid: `laneuid0000${id}`, name, contact_email: '', notes: '', position: id, color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null }) as Swimlane
const card = (id: number, swimlane: number, gates_passed: number): Card => ({
  id, uid: `carduid0000${id}`, column: 10, swimlane, title: `Card ${id}`, description: '', priority: 'medium', assignee: null, labels: [],
  due_date: null, weight: 1, position: id, created_by: { id: 1, username: 'u', display_name: 'U', avatar_url: '' }, created_at: '', updated_at: '',
  last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 1,
  custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '', gates_passed,
}) as Card

describe('#2278 S2: split stage header', () => {
  const cards = [card(1, 20, 0), card(2, 20, 1), card(3, 21, 1)]
  const renderHeader = (over: Partial<React.ComponentProps<typeof ColumnHeader>> = {}) =>
    render(<SortableContext items={[stage.id]}><ColumnHeader column={stage} cards={cards} boardId={1} isAdmin onColumnUpdated={vi.fn()} onRequestDelete={vi.fn()} collapsed={false} onToggleCollapse={vi.fn()} {...over} /></SortableContext>)

  it('shows each sub-header with its own count', () => {
    renderHeader()
    const cells = screen.getAllByTestId('column-sub-count')
    expect(cells).toHaveLength(2)
    expect(cells[0]).toHaveTextContent('Doing: 1 working')
    expect(cells[1]).toHaveTextContent('Ready: 2 waiting')
  })

  it('draws one WIP meter for the whole stage, counting cards in every sub-column against the single limit', () => {
    renderHeader()
    const meters = screen.getAllByRole('meter')
    expect(meters).toHaveLength(1)
    expect(meters[0]).toHaveAttribute('aria-valuemax', '4')
    expect(meters[0]).toHaveAttribute('aria-valuenow', '3')
    expect(meters[0]).toHaveAttribute('aria-valuetext', '3 of 4')
  })

  it('flags the one limit as exceeded by the sum of the sub-columns, not by either alone', () => {
    renderHeader({ cards: [card(1, 20, 0), card(2, 20, 0), card(3, 20, 1), card(4, 21, 1), card(5, 21, 1)] })
    expect(screen.getAllByRole('meter')).toHaveLength(1)
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuetext', '5 of 4')
    expect(screen.getByTestId('column-meter-fill').className).toContain('bg-warning')
  })
})

describe('#2278 S2: the divider renders in every lane', () => {
  const cell = (sw: Swimlane, cards: Card[]) => (
    <BoardCell column={stage} swimlane={sw} cards={cards} boardId={1} canEdit closeEditorOnEnter={false} filteredCardIds={null}
      selectedCardIds={new Set<number>()} onToggleCardSelection={vi.fn()} onCardClick={vi.fn()} onCardAdded={vi.fn()} />
  )

  it('every lane has the same sub-columns and a dashed divider before each non-first one, empty lane included', () => {
    const lanes = [lane(20, 'Lane A'), lane(21, 'Lane B'), lane(22, 'Empty lane')]
    const { container } = render(<>{lanes.map((sw) => <div key={sw.id} data-testid={`lane-${sw.id}`}>{cell(sw, sw.id === 22 ? [] : [card(sw.id * 10, sw.id, 0), card(sw.id * 10 + 1, sw.id, 1)])}</div>)}</>)
    expect(container.querySelectorAll('[data-testid="cell-sub-columns"]')).toHaveLength(3)
    for (const sw of lanes) {
      const laneEl = screen.getByTestId(`lane-${sw.id}`)
      const doing = within(laneEl).getByRole('group', { name: 'Build: Doing' })
      const ready = within(laneEl).getByRole('group', { name: 'Build: Ready' })
      expect(doing.className).not.toContain('border-l')
      expect(ready.className).toContain('border-l')
      expect(ready.className).toContain('border-dashed')
    }
  })
})
