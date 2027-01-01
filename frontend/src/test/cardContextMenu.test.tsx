import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react'
import CardContextMenu, { CARD_MENU_ESCAPE_PRIORITY, SUBMENU_CLOSE_GRACE_MS } from '../components/Card/CardContextMenu'
import { EscapeLowerHandlers } from './escapeSelectionProbe'
import { useEscapeStack } from '../hooks/useEscapeStack'
import { cardActionEntries, reorderChoices, type CardActionContext } from '../utils/cardActions'
import { DEMO_CARD_FOOTER_NOTE } from '../constants/demoCopy'
import type { BoardFull, Card, Column } from '../types'
import type { TrippedLimit } from '../utils/placementLimits'

// Card context menu (#2059, 1.3 UI spec Part 9 § 2).

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 7, uid: 'carduid00007', column: 10, swimlane: 20, title: 'Fix payout rounding',
    description: '', priority: 'low', assignee: null, labels: [],
    due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'alice', display_name: 'Alice', avatar_url: '' },
    created_at: '', updated_at: '', last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: false, archived_at: null, version: 1, custom_field_values: [], blocker_count: 0,
    external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  }
}

const columns: Column[] = [
  { id: 10, uid: 'c1', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
  { id: 11, uid: 'c2', name: 'Doing', position: 1, color: '#10B981', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null },
]
const user = (id: number, name: string) => ({ id, username: name.toLowerCase(), display_name: name, avatar_url: '' })
const members = [
  { id: 1, user: user(1, 'Alice'), role: 'member', is_moderator: false, joined_at: '' },
  { id: 2, user: user(2, 'Victor'), role: 'viewer', is_moderator: false, joined_at: '' },
  // Listed for admins to remove, but refused as an assignee (#1905).
  { id: 3, user: user(3, 'Odd'), role: 'bogus', is_moderator: false, joined_at: '' },
  // All-content access overrides the stored viewer role (#1905).
  { id: 4, user: user(4, 'Ace'), role: 'viewer', is_moderator: false, joined_at: '', has_all_content_access: true },
  { id: null, user: user(5, 'Sid'), role: 'site_admin', joined_at: '' },
] as unknown as BoardFull['members']

const member: CardActionContext = { role: 'member', currentUserId: 1, isModerator: false, demoMode: false, maintenanceBlocked: false }

function renderMenu(cards: Card[] = [makeCard()], ctx: CardActionContext = member, extra: Partial<React.ComponentProps<typeof CardContextMenu>> = {}) {
  const onAction = vi.fn()
  const onClose = vi.fn()
  const utils = render(
    <CardContextMenu
      anchor={{ top: 100, bottom: 100, left: 50 }}
      label={cards.length === 1 ? `Card actions: ${cards[0].title}` : `Actions for ${cards.length} cards`}
      header={cards.length > 1 ? `${cards.length} cards` : undefined}
      entries={cardActionEntries(cards, ctx)}
      columns={columns}
      members={members}
      onAction={onAction}
      onClose={onClose}
      {...extra}
    />,
  )
  return { ...utils, onAction, onClose }
}

const item = (name: string | RegExp) => screen.getByRole('menuitem', { name })

describe('CardContextMenu', () => {
  it('lists the in-cell steps before the columns, behind one divider (#2327)', () => {
    const { onAction } = renderMenu([makeCard()], member, { reorder: reorderChoices({ earlier: 0, later: 3 }) })
    fireEvent.keyDown(item(/Move to…/), { key: 'ArrowRight' })
    const sub = screen.getByRole('menu', { name: 'Move within this cell or to a column' })
    const names = within(sub).getAllByRole('menuitem').map((el) => el.textContent)
    expect(names.slice(0, 2)).toEqual(['Move earlier in this cell', 'Move later in this cell'])
    expect(names.length).toBe(2 + columns.length)
    expect(within(sub).getAllByRole('separator')).toHaveLength(1)
    fireEvent.click(within(sub).getByRole('menuitem', { name: 'Move later in this cell' }))
    expect(onAction).toHaveBeenCalledWith('move', 'later')
  })

  it('without steps the Move submenu is columns only, named as before', () => {
    renderMenu()
    fireEvent.keyDown(item(/Move to…/), { key: 'ArrowRight' })
    const sub = screen.getByRole('menu', { name: 'Move to column' })
    expect(within(sub).queryAllByRole('separator')).toHaveLength(0)
  })

  it('lists the four groups in order with Delete last, and focuses the first item', () => {
    renderMenu()
    const menu = screen.getByRole('menu', { name: 'Card actions: Fix payout rounding' })
    const labels = within(menu).getAllByRole('menuitem').map((el) => el.getAttribute('data-action'))
    expect(labels).toEqual(['open', 'summary', 'copy-link', 'move', 'assign', 'priority', 'block', 'archive', 'delete'])
    expect(within(menu).getAllByRole('separator')).toHaveLength(3)
    expect(item(/Delete card…/)).toHaveClass('focus:ring-danger-emphasis')
    expect(item(/Open card/)).toHaveFocus()
    expect(within(item(/Open card/)).getByText('Enter')).toBeInTheDocument()
    expect(within(item(/Summary/)).getByText('Shift+Enter')).toBeInTheDocument()
  })

  it('shows Unblock card for a manually blocked card', () => {
    renderMenu([makeCard({ blocked_at: '2026-10-01T00:00:00Z', is_blocked: true })])
    expect(item('Unblock card')).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /Block card…/ })).not.toBeInTheDocument()
  })

  it('for a viewer, keeps every item with a visible reason line, never hiding one', () => {
    renderMenu([makeCard()], { ...member, role: 'viewer' })
    expect(item(/Open card/)).not.toHaveAttribute('aria-disabled')
    const block = item(/Block card…/)
    expect(block).toHaveAttribute('aria-disabled', 'true')
    expect(block).toHaveAccessibleDescription("Viewers can't block cards")
    expect(screen.getByText("Viewers can't delete cards")).toBeInTheDocument()
  })

  it('in the hosted demo, Archive and Delete are disabled with the demo footer reason (#2105)', () => {
    const { onAction } = renderMenu([makeCard()], { ...member, demoMode: true })
    for (const name of [/Archive card/, /Delete card…/]) {
      expect(item(name)).toHaveAttribute('aria-disabled', 'true')
      expect(item(name)).toHaveAccessibleDescription(DEMO_CARD_FOOTER_NOTE)
      fireEvent.click(item(name))
    }
    expect(onAction).not.toHaveBeenCalled()
  })

  it('Enter on a disabled item does nothing and re-announces the reason', () => {
    const { onAction } = renderMenu([makeCard()], { ...member, role: 'viewer' })
    const block = item(/Block card…/)
    fireEvent.click(block)
    expect(onAction).not.toHaveBeenCalled()
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent("Viewers can't block cards")
    const first = status.textContent
    fireEvent.click(block)
    expect(status.textContent).not.toBe(first)
  })

  it('a multi-card target shows the count header and disables single-card items', () => {
    renderMenu([makeCard(), makeCard({ id: 8, title: 'Other' })])
    expect(screen.getByText('2 cards')).toBeInTheDocument()
    expect(item(/Open card/)).toHaveAccessibleDescription('Select one card')
    expect(item(/Block card…/)).toHaveAccessibleDescription('Select one card')
    expect(item(/Move to…/)).not.toHaveAttribute('aria-disabled')
  })

  it('roving focus: arrows wrap, Home/End jump, typeahead finds by first letter', () => {
    renderMenu()
    fireEvent.keyDown(item(/Open card/), { key: 'ArrowUp' })
    expect(item(/Delete card…/)).toHaveFocus()
    fireEvent.keyDown(item(/Delete card…/), { key: 'ArrowDown' })
    expect(item(/Open card/)).toHaveFocus()
    fireEvent.keyDown(item(/Open card/), { key: 'End' })
    expect(item(/Delete card…/)).toHaveFocus()
    fireEvent.keyDown(item(/Delete card…/), { key: 'Home' })
    expect(item(/Open card/)).toHaveFocus()
    fireEvent.keyDown(item(/Open card/), { key: 'a' })
    expect(item(/Assign to…/)).toHaveFocus()
    fireEvent.keyDown(item(/Assign to…/), { key: 'a' })
    expect(item(/Archive card/)).toHaveFocus()
  })

  it('type-to-jump matches a typed prefix and skips disabled items (#3129)', () => {
    renderMenu([makeCard()], { ...member, maintenanceBlocked: true })
    const open = item(/Open card/)
    open.focus()
    // Archive is refused in maintenance: reachable by arrows, not by typing.
    fireEvent.keyDown(open, { key: 'a' })
    expect(open).toHaveFocus()
    cleanup()

    renderMenu()
    for (const key of 'se') fireEvent.keyDown(document.activeElement === document.body ? item(/Open card/) : document.activeElement!, { key })
    expect(item(/Set priority/)).toHaveFocus()
  })

  it('type-to-jump works in a submenu with its own search (#3129)', () => {
    renderMenu()
    fireEvent.keyDown(item(/Move to…/), { key: 'm' })
    fireEvent.keyDown(item(/Move to…/), { key: 'ArrowRight' })
    const sub = screen.getByRole('menu', { name: 'Move to column' })
    const first = within(sub).getByRole('menuitem', { name: 'To Do' })
    const last = within(sub).getAllByRole('menuitem').at(-1)!
    fireEvent.keyDown(first, { key: last.textContent!.trim()[0].toLowerCase() })
    expect(last).toHaveFocus()
  })

  it('keeps typeahead letters away from document-level board shortcuts, but not Escape or ⌘K', () => {
    const docKeys: string[] = []
    const onDoc = (e: KeyboardEvent) => { docKeys.push(e.key) }
    document.addEventListener('keydown', onDoc)
    try {
      renderMenu()
      fireEvent.keyDown(item(/Open card/), { key: 's' })
      fireEvent.keyDown(item(/Set priority/), { key: '.' })
      fireEvent.keyDown(item(/Set priority/), { key: 'k', metaKey: true })
      expect(docKeys).toEqual(['k'])
    } finally {
      document.removeEventListener('keydown', onDoc)
    }
  })

  it('runs a plain item through onAction', () => {
    const { onAction } = renderMenu()
    fireEvent.click(item(/Archive card/))
    expect(onAction).toHaveBeenCalledWith('archive')
  })

  it('ArrowRight opens a submenu, ArrowLeft closes only it, and a choice runs with its value', () => {
    const { onAction } = renderMenu()
    fireEvent.keyDown(item(/Move to…/), { key: 'ArrowRight' })
    const sub = screen.getByRole('menu', { name: 'Move to column' })
    expect(item(/Move to…/)).toHaveAttribute('aria-expanded', 'true')
    expect(within(sub).getByRole('menuitem', { name: 'To Do' })).toHaveFocus()
    fireEvent.keyDown(within(sub).getByRole('menuitem', { name: 'To Do' }), { key: 'ArrowLeft' })
    expect(screen.queryByRole('menu', { name: 'Move to column' })).not.toBeInTheDocument()
    expect(item(/Move to…/)).toHaveFocus()
    fireEvent.click(item(/Move to…/))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Doing' }))
    expect(onAction).toHaveBeenCalledWith('move', 11)
  })

  it('Assign lists Unassign and every assignable member; Priority lists the four priorities', () => {
    const { onAction } = renderMenu()
    fireEvent.click(item(/Assign to…/))
    const assign = screen.getByRole('menu', { name: 'Assign to' })
    // Not the viewer, not the out-of-enum row (#1905).
    expect(within(assign).getAllByRole('menuitem').map((e) => e.textContent)).toEqual(['Unassign', 'Alice', 'Ace', 'Sid'])
    fireEvent.click(within(assign).getByRole('menuitem', { name: 'Unassign' }))
    expect(onAction).toHaveBeenCalledWith('assign', null)
    vi.useFakeTimers()
    try {
      fireEvent.mouseEnter(item(/Set priority/))
      act(() => { vi.advanceTimersByTime(SUBMENU_CLOSE_GRACE_MS + 1) })
      expect(screen.queryByRole('menu', { name: 'Assign to' })).not.toBeInTheDocument()
    } finally { vi.useRealTimers() }
    fireEvent.click(item(/Set priority/))
    const prio = screen.getByRole('menu', { name: 'Set priority' })
    expect(within(prio).getAllByRole('menuitem').map((e) => e.textContent)).toEqual(['Low', 'Medium', 'High', 'Urgent'])
    fireEvent.click(within(prio).getByRole('menuitem', { name: 'Urgent' }))
    expect(onAction).toHaveBeenCalledWith('priority', 'urgent')
  })

  it('ArrowRight on a disabled submenu item re-announces instead of opening', () => {
    renderMenu([makeCard()], { ...member, role: 'viewer' })
    fireEvent.keyDown(item(/Move to…/), { key: 'ArrowRight' })
    expect(screen.queryByRole('menu', { name: 'Move to column' })).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent("Viewers can't move cards")
  })

  it(`Escape (priority ${CARD_MENU_ESCAPE_PRIORITY}) closes the submenu first, then the menu, and never the selection`, () => {
    const lower = vi.fn()
    render(<EscapeLowerHandlers onLower={lower} />)
    const { onClose } = renderMenu()
    fireEvent.click(item(/Move to…/))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'Move to column' })).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledWith('escape')
    expect(lower).not.toHaveBeenCalled()
  })

  it('outranks the block-reason form (42) and the card panel (30)', () => {
    const form = vi.fn(() => undefined)
    function Form() { useEscapeStack(form, 42); return null }
    render(<Form />)
    const { onClose } = renderMenu()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledWith('escape')
    expect(form).not.toHaveBeenCalled()
    expect(CARD_MENU_ESCAPE_PRIORITY).toBeGreaterThan(44)
    expect(CARD_MENU_ESCAPE_PRIORITY).toBeLessThan(60)
  })

  it('Tab closes the menu', () => {
    const { onClose } = renderMenu()
    fireEvent.keyDown(item(/Open card/), { key: 'Tab' })
    expect(onClose).toHaveBeenCalledWith('tab')
  })

  it('an outside press or focus leaving it closes the menu; presses inside do not', () => {
    const { onClose } = renderMenu()
    fireEvent.pointerDown(item(/Open card/))
    expect(onClose).not.toHaveBeenCalled()
    // The ⋯ button re-targets the menu with its own click instead.
    const more = document.createElement('button')
    more.setAttribute('data-testid', 'card-more-actions')
    document.body.appendChild(more)
    fireEvent.pointerDown(more)
    expect(onClose).not.toHaveBeenCalled()
    more.remove()
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    fireEvent.pointerDown(outside)
    expect(onClose).toHaveBeenCalledWith('outside')
    onClose.mockClear()
    fireEvent.blur(item(/Open card/), { relatedTarget: outside })
    expect(onClose).toHaveBeenCalledWith('outside')
    outside.remove()
  })

  it('closes on window resize (anchored popover rule)', () => {
    const { onClose } = renderMenu()
    fireEvent(window, new Event('resize'))
    expect(onClose).toHaveBeenCalledWith("layout")
  })

  it('a card face scrolling itself does not close it; any other outside scroll does (#2397)', () => {
    const { onClose } = renderMenu()
    // The ⋯ button overflows the face at coarse pointer: focusing it scrolls the face,
    // and the face scrolls back once focus moves into the menu.
    const face = document.createElement('div')
    face.setAttribute('data-card-id', '7')
    const lane = document.createElement('div')
    lane.appendChild(face)
    document.body.appendChild(lane)
    fireEvent.scroll(face)
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.scroll(lane)
    expect(onClose).toHaveBeenCalledWith("layout")
    lane.remove()
  })

  describe('submenu pointer grace and aria-controls (#2106)', () => {
    afterEach(() => { vi.useRealTimers() })

    it('the open submenu trigger carries aria-controls pointing at the submenu', () => {
      renderMenu()
      expect(item(/Move/)).not.toHaveAttribute('aria-controls')
      fireEvent.click(item(/Move/))
      const sub = screen.getByTestId('card-context-submenu')
      expect(sub.id).toBeTruthy()
      expect(item(/Move/)).toHaveAttribute('aria-controls', sub.id)
      expect(item(/Assign/)).not.toHaveAttribute('aria-controls')
    })

    it('keeps the submenu open during the grace period, then closes it', () => {
      vi.useFakeTimers()
      renderMenu()
      fireEvent.click(item(/Move/))
      fireEvent.mouseEnter(item(/Assign/))
      act(() => { vi.advanceTimersByTime(SUBMENU_CLOSE_GRACE_MS - 1) })
      expect(screen.getByTestId('card-context-submenu')).toBeInTheDocument()
      act(() => { vi.advanceTimersByTime(2) })
      expect(screen.queryByTestId('card-context-submenu')).not.toBeInTheDocument()
    })

    it('entering the submenu cancels the pending close', () => {
      vi.useFakeTimers()
      renderMenu()
      fireEvent.click(item(/Move/))
      fireEvent.mouseEnter(item(/Assign/))
      fireEvent.pointerEnter(screen.getByTestId('card-context-submenu'))
      act(() => { vi.advanceTimersByTime(SUBMENU_CLOSE_GRACE_MS * 3) })
      expect(screen.getByTestId('card-context-submenu')).toBeInTheDocument()
    })

    it('opening another submenu while a close is pending is not closed by the stale timer', () => {
      vi.useFakeTimers()
      renderMenu()
      fireEvent.click(item(/Move/))
      fireEvent.mouseEnter(item(/Assign/))
      fireEvent.click(item(/Assign/))
      act(() => { vi.advanceTimersByTime(SUBMENU_CLOSE_GRACE_MS * 3) })
      expect(screen.getByRole('menu', { name: 'Assign to' })).toBeInTheDocument()
    })

    it('returning to the trigger row cancels the pending close', () => {
      vi.useFakeTimers()
      renderMenu()
      fireEvent.click(item(/Move/))
      fireEvent.mouseEnter(item(/Assign/))
      fireEvent.mouseEnter(item(/Move/))
      act(() => { vi.advanceTimersByTime(SUBMENU_CLOSE_GRACE_MS * 3) })
      expect(screen.getByTestId('card-context-submenu')).toBeInTheDocument()
    })

    it('clears the pending close on unmount', () => {
      vi.useFakeTimers()
      const { unmount } = renderMenu()
      fireEvent.click(item(/Move/))
      const before = vi.getTimerCount()
      fireEvent.mouseEnter(item(/Assign/))
      expect(vi.getTimerCount()).toBe(before + 1)
      unmount()
      expect(vi.getTimerCount()).toBe(before)
    })
  })
})

describe('opening at Move to… (V on a focused board card, #3139)', () => {
  afterEach(cleanup)

  it('opens with the Move submenu showing and its first choice focused; ← goes back to the menu', () => {
    const { onAction } = renderMenu([makeCard()], member, { initialSubmenu: 'move' })
    const sub = screen.getByRole('menu', { name: 'Move to column' })
    expect(item(/Move to…/)).toHaveAttribute('aria-expanded', 'true')
    expect(within(sub).getByRole('menuitem', { name: 'To Do' })).toHaveFocus()
    fireEvent.keyDown(within(sub).getByRole('menuitem', { name: 'To Do' }), { key: 'ArrowLeft' })
    expect(screen.queryByRole('menu', { name: 'Move to column' })).not.toBeInTheDocument()
    expect(item(/Move to…/)).toHaveFocus()
    fireEvent.click(item(/Move to…/))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Doing' }))
    expect(onAction).toHaveBeenCalledWith('move', 11)
  })

  it('one Escape closes the whole menu it opened at Move; after ← the usual two steps apply', () => {
    const first = renderMenu([makeCard()], member, { initialSubmenu: 'move' })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(first.onClose).toHaveBeenCalledTimes(1)
    expect(first.onClose).toHaveBeenCalledWith('escape')
    first.unmount()
    const { onClose } = renderMenu([makeCard()], member, { initialSubmenu: 'move' })
    fireEvent.keyDown(within(screen.getByRole('menu', { name: 'Move to column' })).getByRole('menuitem', { name: 'To Do' }), { key: 'ArrowLeft' })
    fireEvent.click(item(/Move to…/))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'Move to column' })).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(item(/Move to…/)).toHaveFocus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledWith('escape')
  })

  it('after another submenu was opened (a click, as by pointer), Escape is back to two steps', () => {
    const { onClose } = renderMenu([makeCard()], member, { initialSubmenu: 'move' })
    fireEvent.click(item(/Assign to…/))
    fireEvent.click(item(/Move to…/))
    expect(screen.getByRole('menu', { name: 'Move to column' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu', { name: 'Move to column' })).not.toBeInTheDocument()
  })

  it('when Move is not offered, focuses Move to… and announces why instead of opening it', () => {
    renderMenu([makeCard()], { ...member, role: 'viewer' }, { initialSubmenu: 'move' })
    const move = item(/Move to…/)
    expect(move).toHaveFocus()
    expect(move).toHaveAttribute('aria-disabled', 'true')
    // #3174: a disabled Move to… opens nothing, so it carries no popup state and no submenu arrow.
    expect(move).not.toHaveAttribute('aria-haspopup')
    expect(move).not.toHaveAttribute('aria-expanded')
    expect(move.querySelector('svg')).toBeNull()
    expect(screen.queryByRole('menu', { name: 'Move to column' })).not.toBeInTheDocument()
    // The reason is the item's description, read on focus; the live region stays quiet (no double read).
    expect(move).toHaveAccessibleDescription(/\S/)
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('without it, opens on the first item as before', () => {
    renderMenu()
    expect(screen.queryByRole('menu', { name: 'Move to column' })).not.toBeInTheDocument()
    expect(item(/Open card/)).toHaveFocus()
  })
})

describe('Move submenu marks refused destinations (#2946)', () => {
  const wip: TrippedLimit = { scope: 'column', kind: 'wip', mode: 'block', name: 'Doing', current: 5, limit: 5, cardWeight: 1 }
  const open = (moveRefusals?: ReadonlyMap<number, TrippedLimit>, extra: { moveCanOverride?: boolean; columnRules?: ReadonlyMap<number, string> } = { moveCanOverride: true }) => {
    const utils = renderMenu([makeCard()], member, { moveRefusals, ...extra })
    fireEvent.keyDown(item(/Move to…/), { key: 'ArrowRight' })
    return { ...utils, sub: screen.getByRole('menu', { name: 'Move to column' }) }
  }

  it('shows the drag chip text on a refusing destination and keeps it selectable', () => {
    const { sub, onAction } = open(new Map([[11, wip]]))
    const doing = within(sub).getByRole('menuitem', { name: /Doing/ })
    expect(within(doing).getByTestId('move-refusal')).toHaveTextContent('WIP 5/5')
    expect(within(doing).getByTestId('move-refusal').querySelector('[data-status-icon="warning"]')).not.toBeNull()
    expect(within(doing).getByTestId('move-refusal').className).toContain('text-warning-on-tint')
    expect(within(doing).getByTestId('move-refusal').className).not.toContain('danger')
    // Screen readers hear the reason with the destination's name.
    expect(doing).toHaveAccessibleName(/Doing\s*Will refuse unless overridden: WIP limit 5\/5/)
    expect(doing).not.toBeDisabled()
    fireEvent.click(doing)
    expect(onAction).toHaveBeenCalledWith('move', 11)
  })

  // #3174: the wording reads the viewer's own override right; absent means no.
  it.each([false, undefined])('never offers an override to a viewer who cannot override (moveCanOverride=%s)', (canOverride) => {
    const entry: TrippedLimit = { scope: 'column', kind: 'entry', mode: 'block', name: 'Doing', current: 2, limit: 2, cardWeight: 1, fields: ['Design link', 'Estimate'] }
    const { sub } = open(new Map([[11, entry]]), canOverride === undefined ? {} : { moveCanOverride: canOverride })
    const doing = within(sub).getByRole('menuitem', { name: /Doing/ })
    expect(within(doing).getByTestId('move-refusal')).toHaveTextContent('Will refuse: 2 unmet')
    expect(doing).toHaveAccessibleName(/Doing\s*Will refuse: needs Design link, Estimate · Doing/)
    expect(doing.textContent).not.toMatch(/overrid/)
  })

  it('offers the override wording to a viewer who can override', () => {
    const entry: TrippedLimit = { scope: 'column', kind: 'entry', mode: 'block', name: 'Doing', current: 2, limit: 2, cardWeight: 1, fields: ['Design link', 'Estimate'] }
    const { sub } = open(new Map([[11, entry]]))
    const doing = within(sub).getByRole('menuitem', { name: /Doing/ })
    expect(within(doing).getByTestId('move-refusal')).toHaveTextContent('2 unmet, can override')
    expect(doing).toHaveAccessibleName(/Doing\s*Will refuse unless overridden: needs Design link, Estimate · Doing/)
  })

  it('says a hard refusal cannot be overridden', () => {
    const { sub } = open(new Map([[11, { ...wip, mode: 'hard' as const }]]))
    const doing = within(sub).getByRole('menuitem', { name: /Doing/ })
    expect(within(doing).getByTestId('move-refusal').querySelector('[data-status-icon="blocked"]')).not.toBeNull()
    expect(doing).toHaveAccessibleName(/Doing\s*Will refuse: /)
  })

  // #3665: beside the name, a long warning squeezed the name to zero width and the rule to a letter a line.
  // jsdom has no layout, so this pins the order and the wrapping; e2e/move-menu-layout-3665.spec.ts measures it.
  it('stacks the full name, the rule and the warning, all wrapping', () => {
    const entry: TrippedLimit = { scope: 'column', kind: 'entry', mode: 'block', name: 'Doing', current: 1, limit: 1, cardWeight: 1, fields: ['Design review sign-off'] }
    const { sub } = open(new Map([[11, entry]]), { moveCanOverride: true, columnRules: new Map([[11, 'Needs Design review sign-off']]) })
    const doing = within(sub).getByRole('menuitem', { name: /Doing/ })
    const name = within(doing).getByText('Doing')
    const lines = [name, within(doing).getByTestId('move-rules'), within(doing).getByTestId('move-refusal')]
    expect(lines.map((el) => el.textContent)).toEqual(['Doing', 'Needs Design review sign-off', 'Will refuse unless overridden: needs Design review sign-off'])
    for (const el of lines) {
      expect(el).toHaveClass('block', 'break-words')
      expect(el).not.toHaveClass('truncate')
      expect(el.parentElement).toBe(name.parentElement)
    }
    expect(doing).toHaveAccessibleDescription('Needs Design review sign-off')
  })

  it('marks nothing for open destinations, and nothing without a forecast', () => {
    const { sub } = open(new Map([[11, wip]]))
    expect(within(within(sub).getByRole('menuitem', { name: 'To Do' })).queryByTestId('move-refusal')).toBeNull()
    cleanup()
    const none = open(undefined)
    expect(within(none.sub).queryAllByTestId('move-refusal')).toHaveLength(0)
  })
})

describe('Move to… rules line (#3198)', () => {
  afterEach(cleanup)

  it('shows each column\'s rules under its name, described but not part of the name', () => {
    const rules = new Map<number, string>(columns.map((c, i) => [c.id, i === 0 ? 'Needs Design link · Stale after 14 days' : 'No rules']))
    renderMenu([makeCard()], member, { initialSubmenu: 'move', columnRules: rules })
    const sub = screen.getByRole('menu', { name: 'Move to column' })
    const first = within(sub).getByRole('menuitem', { name: columns[0].name })
    expect(first).toHaveAccessibleDescription('Needs Design link · Stale after 14 days')
    expect(within(sub).getAllByTestId('move-rules')).toHaveLength(columns.length)
    // Hover contrast (#3211): the row is the group and the line lifts on hover.
    expect(first).toHaveClass('group')
    expect(within(first).getByTestId('move-rules')).toHaveClass('group-hover:text-fg-secondary')
  })

  it('without a rules map the list is unchanged', () => {
    renderMenu([makeCard()], member, { initialSubmenu: 'move' })
    expect(screen.queryByTestId('move-rules')).not.toBeInTheDocument()
  })
})

describe("a card this viewer can't move: Move to… names who to ask in place of the columns (#3236)", () => {
  afterEach(cleanup)
  const ASK = 'Assigned to Jordan. Ask Jordan or a board admin to move it.'
  // What withMoveRefusalSentence hands the menu for a card assigned to someone else that the member did not create.
  const askEntries = () => cardActionEntries([makeCard()], member).map((e) => (e.id === 'move' ? { ...e, enabled: false, reason: ASK, askInstead: true } : e))

  it('opens like any submenu, and the submenu holds the sentence, not the column list', () => {
    const { onAction } = renderMenu([makeCard()], member, { entries: askEntries() })
    const move = item(/Move to…/)
    expect(move).not.toHaveAttribute('aria-disabled')
    expect(move).toHaveAttribute('aria-haspopup', 'menu')
    // The sentence is not also a second line on the item.
    expect(move).not.toHaveTextContent(ASK)
    fireEvent.click(move)
    const sub = screen.getByRole('menu', { name: 'Move to column' })
    expect(within(sub).getAllByRole('menuitem')).toHaveLength(1)
    const ask = within(sub).getByRole('menuitem', { name: ASK })
    expect(ask).toHaveAttribute('aria-disabled', 'true')
    expect(within(sub).queryByRole('menuitem', { name: 'Doing' })).not.toBeInTheDocument()
    expect(ask).toHaveFocus()
    fireEvent.click(ask)
    expect(onAction).not.toHaveBeenCalled()
    fireEvent.keyDown(ask, { key: 'ArrowDown' })
    expect(ask).toHaveFocus()
    fireEvent.keyDown(ask, { key: 'ArrowLeft' })
    expect(screen.queryByRole('menu', { name: 'Move to column' })).not.toBeInTheDocument()
    expect(move).toHaveFocus()
    fireEvent.keyDown(move, { key: 'ArrowRight' })
    expect(screen.getByRole('menuitem', { name: ASK })).toBeInTheDocument()
  })

  it('V (opening at Move) lands on the sentence', () => {
    renderMenu([makeCard()], member, { entries: askEntries(), initialSubmenu: 'move' })
    expect(screen.getByRole('menuitem', { name: ASK })).toHaveFocus()
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('another disabled reason (a viewer) still opens nothing', () => {
    renderMenu([makeCard()], member, { entries: cardActionEntries([makeCard()], member).map((e) => (e.id === 'move' ? { ...e, enabled: false, reason: 'Moves are paused' } : e)) })
    fireEvent.click(item(/Move to…/))
    expect(screen.queryByRole('menu', { name: 'Move to column' })).not.toBeInTheDocument()
  })
})

describe('CardContextMenu closed by the viewport (#3630)', () => {
  it.each(['resize', 'scroll'])('reports "layout" on a %s while it holds focus, so focus goes back to the card', (event) => {
    const { onClose } = renderMenu()
    screen.getAllByRole('menuitem')[0].focus()
    fireEvent(event === 'resize' ? window : document.body, new Event(event))
    expect(onClose).toHaveBeenCalledWith('layout')
  })

  it('reports "outside" when focus is elsewhere', () => {
    const { onClose } = renderMenu()
    const other = document.body.appendChild(document.createElement('input'))
    other.focus()
    onClose.mockClear()
    fireEvent(window, new Event('resize'))
    expect(onClose).toHaveBeenCalledWith('outside')
    other.remove()
  })
})
