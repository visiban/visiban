import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import PhoneBoard from '../components/Board/PhoneBoard'
import type { Card, Column, Swimlane } from '../types'

// #3375: PhoneBoard re-renders with every board update. Lane lists are counted by the per-card work each one does
// (getTrackStates), card faces inside the real CardItem by a hook it calls once per render.
const count = vi.hoisted(() => ({ lanes: [] as number[], faces: new Set<number>() }))
vi.mock('../utils/stages', async (orig) => {
  const mod = await orig<typeof import('../utils/stages')>()
  return { ...mod, getTrackStates: (...a: Parameters<typeof mod.getTrackStates>) => { count.lanes.push((a[2] as Swimlane).id); return mod.getTrackStates(...a) } }
})
vi.mock('../utils/arrivalCue', () => ({ useArrivalCue: (id: number) => { count.faces.add(id); return false } }))
vi.mock('../api/cards', () => ({ createCard: vi.fn(), updateCard: vi.fn() }))
vi.mock('../api/boards', () => ({ patchSwimlane: vi.fn() }))

const column = {
  id: 1, name: 'Prospect', position: 1, color: '#6B7280', wip_limit: null, weight_limit: null, is_done: false, allow_card_creation: true, policy: null,
  sub_columns: [{ id: 1, uid: 's1', position: 0, name: 'Doing' }, { id: 2, uid: 's2', position: 1, name: 'Ready' }],
} as unknown as Column
const lanes = [1, 2].map((id) => ({ id, name: `Lane ${id}`, color: '#3B82F6', position: id }) as unknown as Swimlane)
const card = (id: number, swimlane: number) => ({
  id, uid: `c${id}`, title: `Card ${id}`, column: 1, swimlane, position: id, labels: [], custom_field_values: [], weight: 1, priority: 'medium',
  due_date: null, is_stale: false, last_moved_at: null, column_entered_at: null, created_at: '2026-01-01T00:00:00Z', gates_passed: 0,
}) as unknown as Card
const cards = [card(1, 1), card(2, 1), card(3, 2)]
const onCardClick = vi.fn()
const onToggle = vi.fn()
const collapsed = new Set<number>()
const nothing = new Set<number>()

// Inline columns, swimlanes and handlers on purpose, as BoardView passes them.
const board = (over: Partial<React.ComponentProps<typeof PhoneBoard>> = {}) => (
  <PhoneBoard columns={[column]} swimlanes={[...lanes]} cards={cards} boardId={1} canEdit filteredCardIds={null} collapsedSwimlaneIds={collapsed}
    onToggleSwimlane={() => {}} selectedCardIds={nothing} onToggleCardSelection={onToggle} onCardClick={onCardClick} showSubColumns={false} onAddColumn={() => {}} {...over} />
)

describe('PhoneBoard re-renders only what changed (#3375)', () => {
  it('holds every lane on an unrelated update, one lane on a card change, one face on a selection', () => {
    const { rerender } = render(board())
    const next = (ui: React.ReactElement) => { count.lanes = []; count.faces = new Set(); rerender(ui) }

    next(board())
    expect(count).toEqual({ lanes: [], faces: new Set() })

    next(board({ cards: cards.map((c) => (c.id === 3 ? { ...c, title: 'Renamed' } : c)) }))
    expect(count).toEqual({ lanes: [2], faces: new Set([3]) })
    expect(screen.getByRole('checkbox', { name: 'Select card Renamed' })).toBeInTheDocument()

    next(board({ selectedCardIds: new Set([1]) }))
    // Card 3 is back to its first title; card 1 is selected; card 2 holds.
    expect(count.faces).toEqual(new Set([1, 3]))
  })

  it('draws Compact rows on a phone, and a layout switch redraws every lane (#3331)', () => {
    const { rerender } = render(board())
    expect(screen.queryByTestId('card-compact-row')).toBeNull()
    count.lanes = []
    rerender(board({ compact: true }))
    expect(screen.getAllByTestId('card-compact-row')).toHaveLength(3)
    expect(new Set(count.lanes)).toEqual(new Set([1, 2]))
    count.lanes = []
    rerender(board({ compact: true }))
    expect(count.lanes).toEqual([])
  })

  it('still opens and selects the right card', () => {
    render(board())
    fireEvent.click(document.querySelector('[data-card-id="2"]')!)
    expect(onCardClick).toHaveBeenCalledWith(cards[1], undefined)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select card Card 3' }))
    expect(onToggle).toHaveBeenCalledWith(3)
  })
})
