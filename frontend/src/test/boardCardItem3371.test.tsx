import { describe, it, expect, vi, afterEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import BoardCardItem from '../components/Card/BoardCardItem'
import CardItem from '../components/Card/CardItem'
import { CardFaceClockContext } from '../components/Card/cardFaceClock'
import { sameJson } from '../utils/sameJson'
import type { Card } from '../types'

// #3371: CardItem's memo now holds, so what it compares, and what a held card still does, matter.
const faces = vi.hoisted(() => ({ renders: 0 }))
vi.mock('../utils/arrivalCue', () => ({ useArrivalCue: () => { faces.renders += 1; return false } }))
vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: { role: 'group', tabIndex: 0 }, listeners: undefined, setNodeRef: () => {}, isDragging: false }),
}))

const jo = { id: 5, username: 'jo', display_name: 'Jo Lee', avatar_url: '' }
function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Held card', description: '', assignee: null, labels: [],
    position: 0, priority: 'low', due_date: null, weight: 1, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    last_moved_at: null, custom_field_values: [], version: 1, gates_passed: 0, attachment_count: 0, checklist_total: 0,
    checklist_done: 0, blocker_count: 0, is_stale: false, archived_at: null, ...overrides,
  } as Card
}

afterEach(() => { vi.useRealTimers() })

describe('BoardCardItem (#3371)', () => {
  it('holds the face for an equal card, and its click and checkbox still hand over the current one', () => {
    const onCardClick = vi.fn()
    const onToggle = vi.fn()
    const { rerender } = render(<BoardCardItem card={makeCard()} onCardClick={onCardClick} onToggleSelection={onToggle} />)
    faces.renders = 0
    const refetched = makeCard()
    rerender(<BoardCardItem card={refetched} onCardClick={onCardClick} onToggleSelection={onToggle} />)
    expect(faces.renders).toBe(0)
    fireEvent.click(document.querySelector('[data-card-id="1"]')!, { shiftKey: true })
    expect(onCardClick.mock.calls[0][0]).toBe(refetched)
    expect(onCardClick.mock.calls[0][1]).toEqual({ peek: true })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select card Held card' }))
    expect(onToggle).toHaveBeenCalledWith(1)
  })

  it('has no checkbox without onToggleSelection', () => {
    render(<BoardCardItem card={makeCard()} onCardClick={() => {}} />)
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })
})

describe('CardItem memo compares the whole card (#3371)', () => {
  it('repaints when only the assignee is renamed (same id, version and updated_at)', () => {
    const { rerender, container } = render(<CardItem card={makeCard({ assignee: jo } as Partial<Card>)} />)
    expect(container.innerHTML).toContain('Jo Lee')
    rerender(<CardItem card={makeCard({ assignee: { ...jo, display_name: 'Jo Park' } } as Partial<Card>)} />)
    expect(container.innerHTML).toContain('Jo Park')
    expect(container.innerHTML).not.toContain('Jo Lee')
  })

  it('re-reads the clock when the board ticks: a due card turns overdue without any change to it', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T12:00:00Z') })
    const card = makeCard({ due_date: '2026-06-15' })
    const at = (tick: number) => <CardFaceClockContext.Provider value={tick}><CardItem card={card} /></CardFaceClockContext.Provider>
    const { rerender } = render(at(1))
    expect(screen.getByRole('group')).not.toHaveTextContent('Overdue')
    vi.setSystemTime(new Date('2026-06-17T12:00:00Z'))
    rerender(at(1))
    expect(screen.getByRole('group')).not.toHaveTextContent('Overdue')
    rerender(at(2))
    expect(screen.getByRole('group')).toHaveTextContent('Overdue')
  })
})

describe('sameJson', () => {
  it.each([
    [{ a: 1, b: [1, { c: null }] }, { b: [1, { c: null }], a: 1 }, true],
    [{ a: 1, b: undefined }, { a: 1 }, true],
    [{ a: 1 }, { a: 1, b: undefined }, true],
    [{ a: 1 }, { a: 1, b: null }, false],
    [{ a: 1, b: 2 }, { a: 1 }, false],
    [[1, 2], [1], false],
    [[1], { 0: 1 }, false],
    [null, {}, false],
    ['1', 1, false],
  ])('%j vs %j is %s', (a, b, same) => { expect(sameJson(a, b)).toBe(same) })
})
