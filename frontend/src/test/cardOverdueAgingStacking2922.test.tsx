import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import type { Card } from '../types'

// #2922 (from #2892/#2906): stacking of the overdue border and the aging inset ring. The border is the card's own
// inline `borderColor`; the 3x aging ring is an inset ring on an aria-hidden overlay CHILD of the card, inside the
// padding box, so the two never share pixels: the red border stays outermost and the severe ring sits just inside it.

vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))
vi.mock('../components/Common/Avatar', () => ({
  default: ({ user }: { user: { display_name: string } }) => <span>{user.display_name}</span>,
}))

const DAY = 86_400_000
const daysAgo = (d: number) => new Date(Date.now() - d * DAY).toISOString()

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Stacked card',
    description: '', priority: 'low', assignee: null, labels: [],
    due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'u', display_name: 'U', avatar_url: '' },
    created_at: daysAgo(60), updated_at: daysAgo(60), last_moved_at: daysAgo(45),
    attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: true, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    archived_at: null, version: 1,
    ...overrides,
  }
}

const render3x = (overrides: Partial<Card> = {}, props: Record<string, unknown> = {}) =>
  render(<CardItem card={makeCard(overrides)} density="comfortable" staleness_threshold_days={14} stale_warning_pct={50} {...props} />)

const face = () => document.querySelector<HTMLElement>('[data-card-id="1"]')!
const ring = (c: HTMLElement) => c.querySelector('.ring-inset.ring-stale-severe')

describe('overdue border and aging inset ring stacking (#2922)', () => {
  it('an overdue 3x card has the danger border on the card and the severe ring inside it on a child', () => {
    const { container } = render3x({ due_date: '2020-01-01' })
    expect(face().style.borderColor).toBe('rgb(var(--danger-emphasis))')
    const overlay = ring(container)
    expect(overlay).not.toBeNull()
    expect(face().contains(overlay)).toBe(true)
    expect(overlay).not.toBe(face())
    // inset: the ring is drawn inside the overlay's box, which fills the padding box, so it cannot cover the border.
    expect(overlay!.className).toMatch(/\binset-0\b/)
    expect(overlay!.className).toMatch(/\bring-2\b/)
    expect(overlay!.getAttribute('aria-hidden')).toBe('true')
    expect(overlay!.className).toMatch(/pointer-events-none/)
  })

  it('a 3x card that is not overdue has the ring but no danger border', () => {
    const { container } = render3x({ due_date: null })
    expect(ring(container)).not.toBeNull()
    expect(face().style.borderColor).toBe('')
  })

  it('an overdue card with no aging has the border and no overlay', () => {
    const { container } = render3x({ due_date: '2020-01-01', is_stale: false, last_moved_at: daysAgo(1), created_at: daysAgo(1) })
    expect(face().style.borderColor).toBe('rgb(var(--danger-emphasis))')
    expect(ring(container)).toBeNull()
  })

  it('an overdue open (current) card keeps the danger border and adds the primary ring outside it', () => {
    render3x({ due_date: '2020-01-01' }, { current: true })
    expect(face().style.borderColor).toBe('rgb(var(--danger-emphasis))')
    expect(face().className).toMatch(/\bring-2 ring-primary-emphasis\b/)
    expect(face().className).not.toMatch(/border-primary-emphasis/)
  })

  it('a non-overdue open card gets the primary border instead', () => {
    render3x({ due_date: null }, { current: true })
    expect(face().className).toMatch(/border-primary-emphasis/)
  })
})
