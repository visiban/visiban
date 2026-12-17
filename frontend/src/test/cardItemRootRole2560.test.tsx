import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import type { Card } from '../types'

// The face holds focusable controls, so its root must not be a widget role (#2560, WCAG 4.1.2,
// axe `nested-interactive`). Real dnd-kit here: the role comes from useDraggable's attributes.

const card: Card = {
  id: 7, uid: 'carduid00007', column: 10, swimlane: 20, title: 'Fix payout rounding',
  description: '', priority: 'low', assignee: null, labels: [],
  due_date: null, weight: 1, position: 0,
  created_by: { id: 1, username: 'alice', display_name: 'Alice', avatar_url: '' },
  created_at: '2026-10-03T00:00:00Z', updated_at: '2026-10-03T00:00:00Z',
  last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
  is_stale: false, archived_at: null, version: 1, custom_field_values: [], blocker_count: 0,
  external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
}

const face = (c: HTMLElement) => c.querySelector('[data-card-id="7"]') as HTMLElement

describe('CardItem root role (#2560)', () => {
  it.each([
    ['editable', {}],
    ['read-only', { readOnly: true }],
  ])('is a focusable, named group and not a button (%s)', (_label, props) => {
    const { container } = render(
      <CardItem card={card} onClick={() => {}} onSelect={() => {}} onOpenMenu={() => {}} {...props} />,
    )
    const root = face(container)
    expect(root).toHaveAttribute('role', 'group')
    expect(root).toHaveAttribute('tabindex', '0')
    expect(root).toHaveAttribute('aria-roledescription', 'draggable')
    expect(root).not.toHaveAttribute('aria-pressed')
    expect(root).toHaveAccessibleName(/Fix payout rounding/)
    expect(root).not.toHaveAccessibleName(/Select card/)
  })

  it('keeps the name without a selection checkbox, and Enter and Space still open it', () => {
    const onClick = vi.fn()
    const { container } = render(<CardItem card={card} onClick={onClick} />)
    expect(face(container)).toHaveAccessibleName(/Fix payout rounding/)
    fireEvent.keyDown(face(container), { key: 'Enter' })
    fireEvent.keyDown(face(container), { key: ' ' })
    expect(onClick).toHaveBeenCalledTimes(2)
  })

  it('describes its keys, never dnd-kit keyboard dragging', () => {
    const { container, rerender } = render(<CardItem card={card} onClick={() => {}} onOpenMenu={() => {}} />)
    expect(face(container)).toHaveAccessibleDescription(
      'Press Enter to open, or Shift+Enter for a summary. Press Shift+F10 for card actions.',
    )
    rerender(<CardItem card={card} onClick={() => {}} />)
    expect(face(container)).toHaveAccessibleDescription('Press Enter to open, or Shift+Enter for a summary.')
    rerender(<CardItem card={card} onClick={() => {}} onOpenMenu={() => {}} readOnly />)
    expect(face(container)).not.toHaveAttribute('aria-describedby')
  })
})

describe('CardItem when the viewer may not move it (#3174)', () => {
  it('drops the drag but keeps opening and the card menu, and never marks the whole card unavailable', () => {
    const onClick = vi.fn()
    const { container, rerender } = render(<CardItem card={card} onClick={onClick} onOpenMenu={() => {}} />)
    expect(face(container)).not.toHaveAttribute('aria-disabled')
    rerender(<CardItem card={card} onClick={onClick} onOpenMenu={() => {}} moveRefused />)
    // The card still opens and takes comments: no aria-disabled on the root (the move controls carry the state).
    expect(face(container)).not.toHaveAttribute('aria-disabled')
    expect(face(container)).toHaveAccessibleDescription(/Press Shift\+F10 for card actions/)
    fireEvent.keyDown(face(container), { key: 'Enter' })
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})
