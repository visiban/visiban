import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import CardPeekPopover from '../components/Card/CardPeekPopover'
import type { Card } from '../types'

// #2920 (owner ruling 2026-12-06): the read-only summary is a non-modal dialog, not role="tooltip", with an Edit
// button that switches to the editable summary; on touch a long-press (500 ms, released within 8 px) opens it.

// `dnd.dragging` stands in for dnd-kit's held touch drag (a 500 ms hold is also its 250 ms drag start).
const dnd = vi.hoisted(() => ({ dragging: false }))
vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: dnd.dragging }),
}))
vi.mock('../components/Common/Avatar', () => ({
  default: ({ user }: { user: { display_name: string } }) => <span>{user.display_name}</span>,
}))

const now = new Date().toISOString()
function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 7, uid: 'carduid00007', column: 10, swimlane: 20, title: 'Summary card',
    description: 'Read-only body', priority: 'low', assignee: null, labels: [],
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
const touch = { pointerType: 'touch', pointerId: 3, isPrimary: true }

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); dnd.dragging = false })

describe('read-only summary dialog and Edit (#2920)', () => {
  it('opens on a 600 ms rest as a named, non-modal dialog that does not take focus', async () => {
    render(<CardItem card={makeCard()} onClick={vi.fn()} />)
    fireEvent.mouseEnter(face())
    await act(async () => { vi.advanceTimersByTime(600) })
    const dlg = screen.getByRole('dialog', { name: 'Card summary: Summary card' })
    expect(dlg).toHaveAttribute('aria-modal', 'false')
    expect(dlg).toHaveTextContent('Shift+Enter to edit · Enter to open')
    expect(dlg.contains(document.activeElement)).toBe(false)
    expect(screen.queryByRole('tooltip', { name: /Summary card/ })).toBeNull()
  })

  it('Edit is a 44px target on a coarse pointer and a strong-bordered secondary button', async () => {
    render(<CardItem card={makeCard()} onClick={vi.fn()} />)
    fireEvent.mouseEnter(face())
    await act(async () => { vi.advanceTimersByTime(600) })
    const cls = screen.getByRole('button', { name: 'Edit' }).className
    expect(cls).toContain('[@media(pointer:coarse)]:min-h-11')
    expect(cls).toContain('[@media(pointer:coarse)]:min-w-11')
    expect(cls).toContain('border-line-strong')
  })

  it('Edit closes the read-only summary and asks for the editable one, without opening the card', async () => {
    const onClick = vi.fn()
    render(<CardItem card={makeCard()} onClick={onClick} />)
    fireEvent.mouseEnter(face())
    await act(async () => { vi.advanceTimersByTime(600) })
    const edit = screen.getByRole('button', { name: 'Edit' })
    // The hover guard must not end the summary on the press that lands on Edit.
    act(() => { fireEvent.pointerDown(edit) })
    act(() => { fireEvent.click(edit) })
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(onClick).toHaveBeenCalledWith({ peek: true })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('no Edit button without an edit path (popover rendered with no onEdit)', () => {
    render(<CardPeekPopover card={makeCard()} anchorRect={new DOMRect(0, 0, 200, 60)} onMouseEnter={() => {}} onMouseLeave={() => {}} />)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('touch long-press opens the read-only summary (#2920)', () => {
  const press = (ms: number, move = { x: 0, y: 0 }, kind: Record<string, unknown> = touch) => {
    act(() => { fireEvent.pointerDown(face(), { ...kind, clientX: 50, clientY: 20 }) })
    act(() => { vi.advanceTimersByTime(ms) })
    if (move.x || move.y) act(() => { fireEvent.pointerMove(face(), { ...kind, clientX: 50 + move.x, clientY: 20 + move.y }) })
    act(() => { fireEvent.pointerUp(face(), { ...kind, clientX: 50 + move.x, clientY: 20 + move.y }) })
  }

  it('a 500 ms hold that stays put opens it, and the click after the release does not open the card', () => {
    const onClick = vi.fn()
    render(<CardItem card={makeCard()} onClick={onClick} />)
    press(550, { x: 3, y: 2 })
    expect(screen.getByRole('dialog', { name: 'Card summary: Summary card' })).toBeInTheDocument()
    act(() => { fireEvent.click(face()) })
    expect(onClick).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    // Later taps open the card as before.
    act(() => { vi.advanceTimersByTime(1000) })
    act(() => { fireEvent.click(face()) })
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('a tap is too short: no summary, and its click opens the card', () => {
    const onClick = vi.fn()
    render(<CardItem card={makeCard()} onClick={onClick} />)
    press(120)
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { fireEvent.click(face()) })
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it('a hold that moves past the slop is a drag, not a long-press', () => {
    render(<CardItem card={makeCard()} onClick={vi.fn()} />)
    press(700, { x: 0, y: 30 })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a canceled pointer never opens it', () => {
    render(<CardItem card={makeCard()} onClick={vi.fn()} />)
    act(() => { fireEvent.pointerDown(face(), { ...touch, clientX: 50, clientY: 20 }) })
    act(() => { vi.advanceTimersByTime(700) })
    act(() => { fireEvent.pointerCancel(face(), touch) })
    act(() => { fireEvent.pointerUp(face(), { ...touch, clientX: 50, clientY: 20 }) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a mouse hold is not a long-press (the mouse has the 600 ms rest)', () => {
    render(<CardItem card={makeCard()} onClick={vi.fn()} />)
    press(700, { x: 0, y: 0 }, { pointerType: 'mouse', pointerId: 1, isPrimary: true })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each([
    ['a read-only card', { readOnly: true }],
    ['a card whose menu is open', { contextTarget: true }],
    ['while the card sheet is open', { peekSuppressed: true }],
  ])('no long-press summary on %s', (_n, props) => {
    render(<CardItem card={makeCard()} onClick={vi.fn()} {...props} />)
    press(700)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a press outside the long-press summary closes it', () => {
    render(<CardItem card={makeCard()} onClick={vi.fn()} />)
    press(600)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    act(() => { fireEvent.pointerDown(document.body, touch) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

// The drag a long-press starts ends in a drop that remounts the card (observed in Chromium touch emulation), which throws
// away the summary the release opened. The release records the card while the drag is live, and a remount within
// LONG_PRESS_REMOUNT_WINDOW_MS (1200 ms) reopens it. Card 8, and every test ends on endHover (which clears the record),
// so nothing carries into another test's mount.
describe('a long-press summary survives the drop remount (#2920)', () => {
  const face8 = () => document.querySelector<HTMLElement>('[data-card-id="8"]')!
  const releaseWhileDragging = () => {
    dnd.dragging = true
    const view = render(<CardItem card={makeCard({ id: 8, title: 'Held card' })} onClick={vi.fn()} />)
    act(() => { fireEvent.pointerDown(face8(), { ...touch, clientX: 50, clientY: 20 }) })
    act(() => { vi.advanceTimersByTime(550) })
    act(() => { fireEvent.pointerUp(face8(), { ...touch, clientX: 52, clientY: 21 }) })
    // Hidden while the drag is live: the peek never renders over a dragging card.
    expect(screen.queryByRole('dialog')).toBeNull()
    view.unmount()
    dnd.dragging = false
  }
  const remount = () => render(<CardItem card={makeCard({ id: 8, title: 'Held card' })} onClick={vi.fn()} />)

  it('the remounted card reopens the summary within the window', () => {
    releaseWhileDragging()
    act(() => { vi.advanceTimersByTime(300) })
    remount()
    expect(screen.getByRole('dialog', { name: 'Card summary: Held card' })).toBeInTheDocument()
    act(() => { fireEvent.mouseLeave(face8()) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a remount after the window does not reopen it', () => {
    releaseWhileDragging()
    act(() => { vi.advanceTimersByTime(1300) })
    remount()
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { fireEvent.mouseLeave(face8()) })
  })

  it('ending the hover clears the record: a later remount does not reopen it', () => {
    dnd.dragging = true
    const view = render(<CardItem card={makeCard({ id: 8, title: 'Held card' })} onClick={vi.fn()} />)
    act(() => { fireEvent.pointerDown(face8(), { ...touch, clientX: 50, clientY: 20 }) })
    act(() => { vi.advanceTimersByTime(550) })
    act(() => { fireEvent.pointerUp(face8(), { ...touch, clientX: 50, clientY: 20 }) })
    act(() => { fireEvent.mouseLeave(face8()) })
    view.unmount()
    dnd.dragging = false
    remount()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a release with no live drag records nothing: the summary opens in place, and a remount does not reopen it', () => {
    const view = render(<CardItem card={makeCard({ id: 8, title: 'Held card' })} onClick={vi.fn()} />)
    act(() => { fireEvent.pointerDown(face8(), { ...touch, clientX: 50, clientY: 20 }) })
    act(() => { vi.advanceTimersByTime(550) })
    act(() => { fireEvent.pointerUp(face8(), { ...touch, clientX: 50, clientY: 20 }) })
    expect(screen.getByRole('dialog', { name: 'Card summary: Held card' })).toBeInTheDocument()
    view.unmount()
    remount()
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => { fireEvent.mouseLeave(face8()) })
  })

  it('the drag overlay copy never reopens it', () => {
    releaseWhileDragging()
    render(<CardItem card={makeCard({ id: 8, title: 'Held card' })} onClick={vi.fn()} overlay />)
    expect(screen.queryByRole('dialog')).toBeNull()
    cleanup()
    remount()
    act(() => { fireEvent.mouseLeave(face8()) })
  })
})
