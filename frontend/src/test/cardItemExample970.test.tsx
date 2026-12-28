import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import type { Card, CardDensity } from '../types'

vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: { role: 'group' }, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))

const card = (overrides: Partial<Card> = {}): Card => ({
  id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Drag me', description: '', priority: 'low', assignee: null,
  labels: [], due_date: null, weight: 1, position: 0, created_by: { id: 1, username: 'alice', display_name: 'Alice', avatar_url: '' },
  created_at: new Date().toISOString(), updated_at: new Date().toISOString(), last_moved_at: null, attachment_count: 0,
  checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 1, custom_field_values: [], blocker_count: 0,
  external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '', ...overrides,
})
const face = () => screen.getByRole('group', { name: /Drag me/ })

describe('CardItem example card (#970)', () => {
  it.each<[string, { density?: CardDensity; compact?: boolean; readOnly?: boolean }]>([
    ['comfortable', { density: 'comfortable' }],
    ['standard', { density: 'standard' }],
    ['dense', { density: 'dense' }],
    ['compact', { compact: true }],
    ['read-only', { readOnly: true }],
  ])('is dashed with the boundary border and named an example: %s', (_name, props) => {
    render(<CardItem card={card()} {...props} isExample />)
    expect(face()).toHaveClass('border-dashed', 'border-line-boundary')
    expect(face()).not.toHaveClass('border-line')
    expect(face()).toHaveAccessibleName(/^Example card\. .*Drag me/)
  })

  it('an overdue example keeps its red border, dashed', () => {
    render(<CardItem card={card({ due_date: '2020-01-01' })} isExample />)
    expect(face()).toHaveClass('border-dashed')
    expect(face()).not.toHaveClass('border-line-boundary')
    expect(face().style.borderColor).toBe('rgb(var(--danger-emphasis))')
  })

  it('the open card keeps the current border', () => {
    render(<CardItem card={card()} isExample current />)
    expect(face()).not.toHaveClass('border-dashed')
    expect(face()).toHaveClass('border-primary-emphasis')
  })

  it('repaints when only isExample changes (memo comparator)', () => {
    const c = card()
    const { rerender } = render(<CardItem card={c} isExample />)
    rerender(<CardItem card={c} />)
    expect(face()).not.toHaveClass('border-dashed')
    expect(face()).toHaveClass('border-line')
    expect(face()).not.toHaveAccessibleName(/Example card/)
    rerender(<CardItem card={c} isExample />)
    expect(face()).toHaveClass('border-dashed')
  })
})
