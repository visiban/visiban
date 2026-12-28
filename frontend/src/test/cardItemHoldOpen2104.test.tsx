import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import type { Card, CustomFieldDefinition } from '../types'

// #2104: on the phone layout a touch held and lifted opens the card without waiting for the browser's click.
// jsdom sends no click of its own, so a bare pointer sequence here is the "no click" browser.
vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))

const now = new Date().toISOString()
function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 7, uid: 'carduid00007', column: 10, swimlane: 20, title: 'Held card',
    description: '', priority: 'low', assignee: null, labels: [],
    due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'u', display_name: 'U', avatar_url: '' },
    created_at: now, updated_at: now, last_moved_at: now,
    attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: false, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    archived_at: null, version: 1,
    ...overrides,
  }
}

const face = () => document.querySelector<HTMLElement>('[data-card-id="7"]')!
const at = { pointerType: 'touch', pointerId: 3, isPrimary: true, clientX: 50, clientY: 50 }

/** Press `el`, wait `ms`, lift. Returns false when the touchend default was canceled. */
function hold(el: Element, ms = 600, lift: Partial<typeof at> = {}) {
  fireEvent.pointerDown(el, at)
  vi.advanceTimersByTime(ms)
  fireEvent.pointerUp(el, { ...at, ...lift })
  return fireEvent.touchEnd(el)
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('hold then lift opens the card on a phone (#2104)', () => {
  const phone = (onClick: () => void, extra: Partial<React.ComponentProps<typeof CardItem>> = {}) =>
    render(<CardItem card={makeCard()} onClick={onClick} peekSuppressed openOnHold {...extra} />)

  it('opens once with no click, without a peek, and cancels the touchend default', () => {
    const onClick = vi.fn()
    phone(onClick)
    const notCanceled = hold(face())
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onClick).toHaveBeenCalledWith()
    expect(notCanceled).toBe(false)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('opens once when the browser does send the click', () => {
    const onClick = vi.fn()
    phone(onClick)
    hold(face())
    fireEvent.click(face())
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('leaves a short tap to the click', () => {
    const onClick = vi.fn()
    phone(onClick)
    expect(hold(face(), 100)).toBe(true)
    expect(onClick).not.toHaveBeenCalled()
    fireEvent.click(face())
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('opens nothing for a press that moved past the slop, even if it came back', () => {
    const onClick = vi.fn()
    phone(onClick)
    hold(face(), 600, { clientY: 80 })
    fireEvent.pointerDown(face(), at)
    fireEvent.pointerMove(face(), { ...at, clientY: 80 })
    vi.advanceTimersByTime(600)
    fireEvent.pointerUp(face(), at)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('opens nothing for a canceled press (a scroll)', () => {
    const onClick = vi.fn()
    phone(onClick)
    fireEvent.pointerDown(face(), at)
    vi.advanceTimersByTime(600)
    fireEvent.pointerCancel(face(), at)
    fireEvent.pointerUp(face(), at)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('does nothing on a read-only card', () => {
    const onClick = vi.fn()
    phone(onClick, { readOnly: true })
    expect(hold(face())).toBe(true)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('does nothing on a card with no onClick', () => {
    render(<CardItem card={makeCard()} openOnHold />)
    expect(hold(face())).toBe(true)
  })

  it.each([
    ['the More actions button', () => screen.getByRole('button', { name: 'More actions' })],
    ['the select checkbox', () => screen.getByRole('checkbox', { name: 'Select card Held card' })],
    ['a quick-edit chip, which lets pointerdown bubble', () => screen.getByRole('button', { name: /^Signed off/ })],
    ['the tracker link', () => screen.getByRole('link', { name: /acme#1/ })],
    ['a URL field link', () => screen.getByRole('link', { name: /Open example\.com/ })],
  ])('does not open the card for a hold on %s', (_name, control) => {
    const onClick = vi.fn()
    const defs = [
      { id: 1, name: 'Signed off', field_type: 'checkbox', show_on_card: true, position: 0, options: [] },
      { id: 2, name: 'Site', field_type: 'url', show_on_card: true, position: 1, options: [] },
    ] as unknown as CustomFieldDefinition[]
    render(
      <CardItem
        card={makeCard({
          external_ref: { provider: 'gitlab', ref: 'acme#1', url: 'https://gitlab.com/acme/x/-/issues/1' } as Card['external_ref'],
          custom_field_values: [{ field_definition: 2, value: 'https://example.com/x' }] as Card['custom_field_values'],
        })}
        onClick={onClick}
        peekSuppressed
        openOnHold
        onSelect={vi.fn()}
        onOpenMenu={vi.fn()}
        boardId={1}
        onCardUpdated={vi.fn()}
        customFieldDefinitions={defs}
      />,
    )
    expect(hold(control())).toBe(true)
    expect(onClick).not.toHaveBeenCalled()
  })

  // The grid passes `peekSuppressed` while a card is open; a hold there must behave as before.
  it('grid card with peekSuppressed and no openOnHold: a hold does nothing', () => {
    const onClick = vi.fn()
    render(<CardItem card={makeCard()} onClick={onClick} peekSuppressed />)
    expect(hold(face())).toBe(true)
    expect(onClick).not.toHaveBeenCalled()
  })
})
