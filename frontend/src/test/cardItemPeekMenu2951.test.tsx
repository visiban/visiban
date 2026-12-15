import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, act } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import type { Card } from '../types'
import { useEscapeStack } from '../hooks/useEscapeStack'

// #2951 — opening the card's menu ends the hover peek.

vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))

function makeCard(): Card {
  return {
    id: 7, uid: 'carduid00007', column: 10, swimlane: 20, title: 'Fix payout rounding',
    description: 'desc', priority: 'low', assignee: null, labels: [],
    due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'alice', display_name: 'Alice', avatar_url: '' },
    created_at: '2026-10-03T00:00:00Z', updated_at: '2026-10-03T00:00:00Z',
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: false, archived_at: null, version: 1, custom_field_values: [], blocker_count: 0,
    external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
  }
}

const face = (c: HTMLElement) => c.querySelector('[data-card-id="7"]') as HTMLElement
const peek = () => document.querySelector('[data-card-peek]')
const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })

describe('CardItem — menu closes the hover peek (#2951)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    Element.prototype.getBoundingClientRect = vi.fn(() => ({
      top: 100, left: 50, bottom: 160, right: 250, width: 200, height: 60, x: 50, y: 100, toJSON: () => {},
    }))
  })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  it('clicking ⋯ with the peek open removes the peek', async () => {
    const { container, getByTestId } = render(<CardItem card={makeCard()} onOpenMenu={vi.fn()} />)
    fireEvent.mouseEnter(face(container))
    await advance(600)
    expect(peek()).not.toBeNull()
    fireEvent.click(getByTestId('card-more-actions'))
    expect(peek()).toBeNull()
  })

  it('clicking ⋯ before 600 ms cancels the pending peek', async () => {
    const { container, getByTestId } = render(<CardItem card={makeCard()} onOpenMenu={vi.fn()} />)
    fireEvent.mouseEnter(face(container))
    await advance(300)
    fireEvent.click(getByTestId('card-more-actions'))
    await advance(1000)
    expect(peek()).toBeNull()
  })

  it('starts no peek while contextTarget, and peeks again once the menu closes', async () => {
    const card = makeCard()
    const { container, rerender } = render(<CardItem card={card} contextTarget />)
    fireEvent.mouseEnter(face(container))
    await advance(1000)
    expect(peek()).toBeNull()
    fireEvent.mouseLeave(face(container))
    rerender(<CardItem card={card} contextTarget={false} />)
    fireEvent.mouseEnter(face(container))
    await advance(600)
    expect(peek()).not.toBeNull()
  })

  it('contextTarget flipping on closes a visible peek', async () => {
    const card = makeCard()
    const { container, rerender } = render(<CardItem card={card} />)
    fireEvent.mouseEnter(face(container))
    await advance(600)
    expect(peek()).not.toBeNull()
    rerender(<CardItem card={card} contextTarget />)
    expect(peek()).toBeNull()
  })

  it('right-click with the peek open removes the peek', async () => {
    const { container } = render(<CardItem card={makeCard()} onOpenMenu={vi.fn()} />)
    fireEvent.mouseEnter(face(container))
    await advance(600)
    expect(peek()).not.toBeNull()
    fireEvent.contextMenu(face(container), { clientX: 120, clientY: 80 })
    expect(peek()).toBeNull()
  })
})

// #3155 — Escape belongs to the summary while it shows; it must not reach the page-level handler.
describe('CardItem — Escape closes the hover peek and nothing else (#3155)', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('the first Escape closes the peek; the next one reaches the page', async () => {
    const page = vi.fn()
    function Page() {
      useEscapeStack(page, 0)
      return <CardItem card={makeCard()} />
    }
    const { container } = render(<Page />)
    fireEvent.mouseEnter(face(container))
    await advance(600)
    expect(peek()).not.toBeNull()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(peek()).toBeNull()
    expect(page).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(page).toHaveBeenCalledOnce()
  })

  it('Escape before the peek shows cancels the pending hover', async () => {
    const { container } = render(<CardItem card={makeCard()} />)
    fireEvent.mouseEnter(face(container))
    await advance(300)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await advance(1000)
    expect(peek()).toBeNull()
  })

  it('Escape dismisses a visible aging tooltip and stays on the page', () => {
    const page = vi.fn()
    function Page() {
      useEscapeStack(page, 0)
      const moved = new Date(Date.now() - 40 * 86_400_000).toISOString()
      return <CardItem card={{ ...makeCard(), is_stale: true, last_moved_at: moved }} />
    }
    const { container } = render(<Page />)
    fireEvent.mouseEnter(face(container))
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
    expect(page).not.toHaveBeenCalled()
  })
})
