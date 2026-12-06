import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import { ARRIVAL_CUE_MS, arrivalAnnouncement, clearArrivals, markArrival } from '../utils/arrivalCue'
import type { Card } from '../types'

// The arrival cue (#2892): someone else's move rings the card and says "Moved" for 4 s.
vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: { role: 'group', tabIndex: 0 }, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))

const card = {
  id: 7, uid: 'carduid00007', column: 10, swimlane: 20, title: 'Fix payout rounding', description: '', priority: 'low', assignee: null, labels: [],
  due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'alice', display_name: 'Alice', avatar_url: '' },
  created_at: '2026-10-03T00:00:00Z', updated_at: '2026-10-03T00:00:00Z', last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
  is_stale: false, archived_at: null, version: 1, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
} as unknown as Card

afterEach(() => { clearArrivals(); vi.useRealTimers() })

describe('arrival cue', () => {
  it('shows the ring and the word Moved, pulsing only when motion is allowed, then ends after 4 s', () => {
    vi.useFakeTimers()
    const { container, queryByTestId } = render(<CardItem card={card} />)
    const face = container.querySelector('[data-card-id="7"]') as HTMLElement
    expect(queryByTestId('card-arrival')).toBeNull()
    act(() => markArrival(7))
    expect(queryByTestId('card-arrival')).toHaveTextContent('Moved')
    // The live region announces the move, so the word stays out of the card's accessible name (#2892).
    expect(queryByTestId('card-arrival')).toHaveAttribute('aria-hidden', 'true')
    expect(face.className).toContain('outline-dashed')
    expect(face.className).toContain('motion-safe:animate-pulse')
    expect(face.className).not.toMatch(/(^|\s)animate-pulse/)
    act(() => { vi.advanceTimersByTime(ARRIVAL_CUE_MS - 1) })
    expect(queryByTestId('card-arrival')).not.toBeNull()
    act(() => { vi.advanceTimersByTime(2) })
    expect(queryByTestId('card-arrival')).toBeNull()
  })

  it('only the moved card shows it, and the open card keeps its own ring', () => {
    const { queryByTestId, container, rerender } = render(<CardItem card={{ ...card, id: 8 } as Card} />)
    act(() => markArrival(7))
    expect(queryByTestId('card-arrival')).toBeNull()
    rerender(<CardItem card={card} current />)
    const face = container.querySelector('[data-card-id="7"]') as HTMLElement
    expect(face.className).toContain('ring-primary-emphasis')
    expect(face.className).not.toContain('ring-info')
  })

  it('words one move and coalesces a bulk move', () => {
    expect(arrivalAnnouncement([{ cardId: 1, columnName: 'Review', actorName: 'Sam' }])).toBe('Moved to Review by Sam')
    const two = [{ cardId: 1, columnName: 'Review', actorName: 'Sam' }, { cardId: 2, columnName: 'Review', actorName: 'Sam' }]
    expect(arrivalAnnouncement(two)).toBe('2 cards were moved by Sam')
    expect(arrivalAnnouncement([...two, { cardId: 3, columnName: 'Done', actorName: 'Jo' }])).toBe('3 cards were moved by others')
  })
})

// #2892: ring and border stacking, outermost first: open-card ring, context target, search highlight (replaces the
// selected ring), selected ring. The arrival cue is a dashed outline, not part of the ring chain, so it never hides
// under a ring: with another ring on it sits 5px outside that ring, and the word "Moved" always shows.
describe('ring stacking order', () => {
  const faceOf = (c: Record<string, boolean>) => {
    const { container, queryByTestId } = render(<CardItem card={card} {...c} />)
    act(() => markArrival(7))
    return { cls: (container.querySelector('[data-card-id="7"]') as HTMLElement).className, word: queryByTestId('card-arrival') }
  }

  it('open card keeps its ring and the arrival outline sits outside it', () => {
    const { cls, word } = faceOf({ current: true, selected: true })
    expect(cls).toContain('ring-primary-emphasis')
    expect(cls).not.toContain('ring-info')
    expect(cls).toContain('outline-offset-[5px]')
    expect(word).toHaveTextContent('Moved')
  })
  it('the search highlight replaces the selected ring while active, and Moved still shows', () => {
    const { cls, word } = faceOf({ highlighted: true, selected: true })
    expect(cls).toContain('ring-offset-1')
    expect(cls).not.toContain('bg-primary-emphasis/20')
    expect(cls).toContain('outline-dashed')
    expect(cls).toContain('outline-offset-[5px]')
    expect(word).toHaveTextContent('Moved')
  })
  it('selected keeps its ring; arrival is dashed so it differs from the solid highlight ring', () => {
    const { cls, word } = faceOf({ selected: true })
    expect(cls).toContain('ring-primary-soft')
    expect(cls).toContain('outline-dashed')
    expect(word).toHaveTextContent('Moved')
  })
  it('alone, the outline hugs the card', () => {
    expect(faceOf({}).cls).toContain('outline-offset-0')
  })
})
