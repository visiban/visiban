import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import type { Card } from '../types'

// #2911: a red outline means overdue only, so the 3x inset ring left the face. A card 2x or more past its stale
// threshold whose lead is overdue, due soon or blocked says so on that same line instead: `Due in 2 days · Stale 43d`
// (Dense: `· 43d` with sr-only "Stale "). Below 2x, without the server's is_stale, in the compact layout, in a done
// column and when stale itself leads, there is no callout.

vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))
vi.mock('../components/Common/Avatar', () => ({
  default: ({ user }: { user: { display_name: string } }) => <span>{user.display_name}</span>,
}))

const DAY = 86_400_000
const daysAgo = (d: number) => new Date(Date.now() - d * DAY).toISOString()
const inDays = (d: number) => new Date(Date.now() + d * DAY).toISOString().slice(0, 10)

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Ho Chi Minh Tech',
    description: '', priority: 'low', assignee: null, labels: [],
    due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'u', display_name: 'U', avatar_url: '' },
    created_at: daysAgo(90), updated_at: daysAgo(90), last_moved_at: daysAgo(43),
    attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: true, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    archived_at: null, version: 1,
    ...overrides,
  }
}

type Density = 'comfortable' | 'standard' | 'dense'
const renderCard = (overrides: Partial<Card> = {}, props: Record<string, unknown> = {}) =>
  render(<CardItem card={makeCard(overrides)} density="comfortable" staleness_threshold_days={7} stale_warning_pct={50} {...props} />)
const callout = () => screen.queryByTestId('card-stale-callout')

describe('stale callout on the lead line (#2911)', () => {
  it('a due-soon card at 6x its threshold reads "Due ... · Stale 43d" on its status row', () => {
    renderCard({ due_date: inDays(2) })
    const row = screen.getByTestId('card-status-row')
    expect(within(row).getByTestId('card-status-line').getAttribute('data-status-kind')).toBe('due-soon')
    expect(within(row).getByTestId('card-stale-callout').textContent).toBe('·Stale 43d')
    // The dot is decoration; the words are what a screen reader hears.
    expect(within(row).getByTestId('card-stale-callout').querySelector('[aria-hidden="true"]')!.textContent).toBe('·')
  })

  it.each(['comfortable', 'standard'] as Density[])('%s: an overdue 2x card carries the full callout in the danger-on-tint tone', (density) => {
    renderCard({ due_date: '2020-01-01', last_moved_at: daysAgo(15) }, { density })
    expect(callout()!.textContent).toBe('·Stale 15d')
    expect(callout()!.className).toMatch(/text-danger-on-tint/)
  })

  it('dense: the short form with sr-only "Stale ", and no second stale clock after it', () => {
    renderCard({ due_date: inDays(1) }, { density: 'dense' })
    const c = callout()!
    expect(c.textContent).toBe('·Stale 43d')
    expect(c.querySelector('.sr-only')!.textContent).toBe('Stale ')
    expect(screen.queryByTestId('card-secondary-stale')).toBeNull()
  })

  it('blocked lead: the callout sits outside the role="img" indicator and the sr list drops "Also stale"', () => {
    renderCard({ is_blocked: true, blocked_at: daysAgo(3), blocked_reason: 'Waiting on legal' })
    const blocked = screen.getByTestId('card-blocked-indicator')
    expect(blocked.contains(callout())).toBe(false)
    expect(callout()!.textContent).toBe('·Stale 43d')
    expect(screen.queryByTestId('card-secondary-sr')?.textContent ?? '').not.toMatch(/stale/i)
    // The footer clock stays as the full face's secondary marker.
    expect(screen.getByTestId('card-secondary-stale')).toBeTruthy()
  })

  it.each([
    ['stale below 2x', { due_date: inDays(2), last_moved_at: daysAgo(10) }, {}],
    ['the server does not call it stale', { due_date: inDays(2), is_stale: false }, {}],
    ['stale itself leads', { due_date: null }, {}],
    ['a done column', { due_date: inDays(2) }, { inDoneColumn: true }],
    ['the compact layout', { due_date: inDays(2) }, { compact: true }],
    ['a needed-now/planned lead (not overdue, due soon or blocked)', { due_date: null, is_stale: false }, {}],
  ] as const)('no callout when %s', (_n, overrides, props) => {
    renderCard(overrides as Partial<Card>, props)
    expect(callout()).toBeNull()
  })
})
