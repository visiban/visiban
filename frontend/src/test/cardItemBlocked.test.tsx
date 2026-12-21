import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import { ALL_SECTIONS_ON, CardSectionsContext } from '../components/Board/cardSections'
import type { Card } from '../types'

vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))

vi.mock('../components/Common/Avatar', () => ({
  default: ({ user }: { user: { display_name: string } }) => <span data-testid="avatar">{user.display_name}</span>,
}))

const NOW = new Date('2026-10-04T05:00:00Z')

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Blocked card',
    description: '', priority: 'low', assignee: null, labels: [],
    due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'alice', display_name: 'Alice', avatar_url: '' },
    created_at: '2026-10-03T00:00:00Z', updated_at: '2026-10-03T00:00:00Z',
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: false, archived_at: null, version: 1, custom_field_values: [], blocker_count: 0,
    external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  }
}

const manual = { is_blocked: true, blocked_at: '2026-10-01T00:00:00Z', blocked_reason: 'Waiting on customer' }

describe('CardItem — blocked indicator (#1149)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shows the glyph with elapsed time and names the reason', () => {
    render(<CardItem card={makeCard(manual)} density="standard" />)
    const indicator = screen.getByRole('img', { name: 'Blocked 3d 5h: Waiting on customer' })
    expect(indicator).toHaveTextContent('Blocked · Waiting on customer')
    expect(indicator).toHaveAttribute('title', 'Blocked 3d 5h: Waiting on customer')
    expect(indicator).toHaveClass('text-danger')
  })

  it.each(['comfortable', 'standard', 'dense'] as const)('renders at %s density', (density) => {
    render(<CardItem card={makeCard(manual)} density={density} />)
    // #2892: the lead reads `Blocked · <reason>`; the one-row Dense face keeps the short word.
    expect(screen.getByTestId('card-blocked-indicator')).toHaveTextContent(density === 'dense' ? /^Blocked$/ : 'Blocked · Waiting on customer')
    // #3021: the mark is the shared filled circle, not a bespoke path
    expect(screen.getByTestId('card-blocked-indicator').querySelector('[data-status-icon="blocked-filled"]')).not.toBeNull()
  })

  it('renders in the compact layout too, as the short word with the full label in its name (#2906)', () => {
    render(<CardItem card={makeCard(manual)} density="standard" compact />)
    // #3317: the glyph leads the Compact row; the short word follows the title and the full label is in the name.
    expect(screen.getByTestId('card-compact-signal-glyph')).toBeInTheDocument()
    expect(screen.getByTestId('card-compact-signal-word')).toHaveTextContent(/^Blocked$/)
    expect(screen.getByTestId('card-compact-row')).toHaveTextContent(/, Blocked/)
  })

  it('still shows Blocked on the face with the Relations section off (#2891)', () => {
    render(
      <CardSectionsContext.Provider value={{ ...ALL_SECTIONS_ON, relations: false }}>
        <CardItem card={makeCard({ blocker_count: 2, is_blocked: true })} density="standard" />
      </CardSectionsContext.Provider>,
    )
    expect(screen.getByRole('img', { name: 'Blocked by 2 cards' })).toHaveTextContent('Blocked')
  })

  it('keeps the relation-only form unchanged: icon, numeral from 2, no duration', () => {
    const { rerender } = render(<CardItem card={makeCard({ blocker_count: 1, is_blocked: true })} density="standard" />)
    const one = screen.getByRole('img', { name: 'Blocked by 1 card' })
    expect(one.textContent).toBe('Blocked')
    rerender(<CardItem card={makeCard({ blocker_count: 2, is_blocked: true })} density="standard" />)
    expect(screen.getByRole('img', { name: 'Blocked by 2 cards' })).toHaveTextContent(/^Blocked$/)
  })

  it('shows the duration and keeps the relation count in the name when both apply', () => {
    render(<CardItem card={makeCard({ ...manual, blocker_count: 2 })} density="standard" />)
    const indicator = screen.getByRole('img', { name: 'Blocked 3d 5h: Waiting on customer. Also blocked by 2 cards' })
    expect(indicator).toHaveTextContent('Blocked · Waiting on customer')
    expect(indicator).not.toHaveTextContent('2')
  })

  it('renders nothing for an unblocked card', () => {
    render(<CardItem card={makeCard()} density="standard" />)
    expect(screen.queryByTestId('card-blocked-indicator')).not.toBeInTheDocument()
  })

  it('a block adds no colored border on the calm face (blocked is text, not a border)', () => {
    const { container, rerender } = render(<CardItem card={makeCard(manual)} density="standard" />)
    const bordered = () => container.querySelector<HTMLElement>('[style*="border-color"]')
    expect(bordered()).toBeNull()
    rerender(<CardItem card={makeCard({ blocker_count: 1, is_blocked: true })} density="standard" />)
    expect(bordered()).toBeNull()
  })

  it('the aging tooltip of a stale, manually blocked card says it is blocked', () => {
    const stale = {
      ...manual, is_stale: true,
      last_moved_at: new Date(NOW.getTime() - 41 * 86_400_000).toISOString(),
    }
    const { container } = render(<CardItem card={makeCard(stale)} density="standard" staleness_threshold_days={14} />)
    const titled = [...container.querySelectorAll('[title]')].map((el) => el.getAttribute('title'))
    expect(titled.some((t) => t?.startsWith('Stale') && t.endsWith('· blocked'))).toBe(true)
  })

  it('re-renders when only the block state changes', () => {
    const { rerender } = render(<CardItem card={makeCard()} density="standard" />)
    rerender(<CardItem card={makeCard(manual)} density="standard" />)
    expect(screen.getByTestId('card-blocked-indicator')).toBeInTheDocument()
    rerender(<CardItem card={makeCard({ ...manual, blocked_reason: 'Vendor' })} density="standard" />)
    expect(screen.getByRole('img', { name: 'Blocked 3d 5h: Vendor' })).toBeInTheDocument()
  })
})
