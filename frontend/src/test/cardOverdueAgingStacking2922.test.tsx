import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import type { Card } from '../types'

// #2922 (from #2892/#2906): stacking of the overdue border and the aging overlay. The border is the card's own
// inline `borderColor`; the aging tint is an aria-hidden overlay CHILD of the card. #2911 removed the 3x inset ring
// from that overlay: a red outline means overdue only, so a 3x stale card that is not overdue has no colored edge.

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
const overlayOf = (c: HTMLElement) => c.querySelector<HTMLElement>('.bg-stale-severe\\/20')
const anyRing = (c: HTMLElement) => c.querySelector('[class*="ring-stale-severe"], .ring-inset[aria-hidden="true"]')

describe('overdue border and aging overlay stacking (#2922, #2911)', () => {
  it('an overdue 3x card has the danger border on the card, the tint on a child, and no ring', () => {
    const { container } = render3x({ due_date: '2020-01-01' })
    expect(face().style.borderColor).toBe('rgb(var(--danger-emphasis))')
    const overlay = overlayOf(container)
    expect(overlay).not.toBeNull()
    expect(face().contains(overlay)).toBe(true)
    expect(overlay).not.toBe(face())
    expect(overlay!.className).toMatch(/\binset-0\b/)
    expect(overlay!.className).not.toMatch(/\bring-/)
    expect(overlay!.getAttribute('aria-hidden')).toBe('true')
    expect(overlay!.className).toMatch(/pointer-events-none/)
    expect(anyRing(container)).toBeNull()
  })

  it('a 3x card that is not overdue has no red edge at all: no danger border and no ring (#2911)', () => {
    const { container } = render3x({ due_date: null })
    expect(overlayOf(container)).not.toBeNull()
    expect(anyRing(container)).toBeNull()
    expect(face().style.borderColor).toBe('')
    expect(face().className).toMatch(/\bborder-line\b/)
  })

  it.each(['comfortable', 'standard', 'dense'] as const)('%s: a stale-only card at every stage keeps the neutral border', (density) => {
    for (const idle of [8, 15, 30, 45]) {
      const { unmount } = render(<CardItem card={makeCard({ last_moved_at: daysAgo(idle), due_date: null })} density={density} staleness_threshold_days={14} stale_warning_pct={50} />)
      expect(face().style.borderColor).toBe('')
      expect(anyRing(document.body)).toBeNull()
      unmount()
    }
  })

  it.each(['comfortable', 'standard', 'dense'] as const)('%s: an overdue card keeps the danger border', (density) => {
    render(<CardItem card={makeCard({ due_date: '2020-01-01' })} density={density} staleness_threshold_days={14} stale_warning_pct={50} />)
    expect(face().style.borderColor).toBe('rgb(var(--danger-emphasis))')
  })

  it('an overdue card with no aging has the border and no overlay', () => {
    const { container } = render3x({ due_date: '2020-01-01', is_stale: false, last_moved_at: daysAgo(1), created_at: daysAgo(1) })
    expect(face().style.borderColor).toBe('rgb(var(--danger-emphasis))')
    expect(overlayOf(container)).toBeNull()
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
