/**
 * #3127 — the one-time "Moved here" notes for Board actions and View. Which note shows is #3201's one first-meet
 * decision (`pickFirstMeetMessage`): Board actions before View, never together with a column tip, held back (and not
 * spent) while the onboarding tour runs, and only for accounts that knew the old toolbar (the server lists the keys as
 * dismissed for everyone else). `MovedHereNote` only draws: it never takes focus, Esc or "Got it" dismisses it, and a
 * dismissal from inside the note gives focus back to the trigger.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { useState } from 'react'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { BoardFull, Column, User } from '../types'

const mockDismiss = vi.fn()
vi.mock('../api/auth', () => ({
  dismissNotice: (...a: unknown[]) => mockDismiss(...a),
  updateQuietDefaultsPrefs: vi.fn(),
}))

import MovedHereNote from '../components/Board/MovedHereNote'
import BoardViewMenu from '../components/Board/BoardViewMenu'
import BoardChromeMenu, { CHROME_HINT_SEEN_KEY, CHROME_HINT_TEXT } from '../components/Board/BoardChromeMenu'
import { boardActionsMovedText, viewMovedText } from '../components/Board/movedHereText'
import { pickFirstMeetMessage, useFirstMeetMessage, type FirstMeetInput } from '../hooks/useFirstMeetMessage'
import { markOnboardingTourRunning } from '../utils/onboardingTourRunning'
import { BUTTON_VARIANT_CLASSES } from '../components/Page/buttonClasses'

const col = (id: number, extra: Partial<Column> = {}): Column => ({ id, uid: `c${id}`, name: `Col ${id}`, position: id, color: '#000', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null, ...extra } as Column)
const tracked = col(3, { name: 'Build', tracks: [{ id: 1, field_id: 9, field_uid: 'f9', name: 'Design', position: 0 }] })
const board = (columns: Column[]) => ({ columns, custom_field_definitions: [], custom_field_sets: [], always_show_column_rules: false } as unknown as BoardFull)
const user = (dismissed: string[] = []) => ({ id: 7, show_column_rules: null, dismissed_notices: dismissed } as unknown as User)

const base = (extra: Partial<FirstMeetInput> = {}): FirstMeetInput => ({
  board: board([col(1), tracked]),
  user: user(),
  role: 'member',
  tourRunning: false,
  visit: {},
  localDismissed: new Set(),
  showSubColumns: true,
  hiddenColumnIds: new Set(),
  collapsedColumnIds: new Set(),
  boardActionsOnScreen: true,
  viewMenuOnScreen: true,
  ...extra,
})

const ADMIN_ITEMS = [
  { id: 'rename-board', label: 'Rename board' },
  { id: 'board-settings', label: 'Board settings', shortcut: '⌘,' },
  { id: 'export-board', label: 'Export board', shortcut: '⌘⇧E' },
  { id: 'full-history', label: 'Full history', shortcut: 'H' },
  { id: 'shortcuts', label: 'Keyboard shortcuts', shortcut: '?' },
]

describe('pickFirstMeetMessage — Moved here notes (#3127)', () => {
  it('Board actions comes first, before any column tip, for every board role', () => {
    for (const role of ['member', 'collaborator', 'viewer', 'admin'] as const) {
      expect(pickFirstMeetMessage(base({ role }))).toEqual({ kind: 'moved', key: 'moved_board_actions' })
    }
  })

  it('View only once Board actions is dismissed, and then before a tip', () => {
    expect(pickFirstMeetMessage(base({ user: user(['moved_board_actions']) }))).toEqual({ kind: 'moved', key: 'moved_view' })
    expect(pickFirstMeetMessage(base({ user: user(['moved_board_actions', 'moved_view']) }))).toMatchObject({ kind: 'tip', key: 'tip_tracks' })
    // Dismissed View alone does not skip ahead of Board actions.
    expect(pickFirstMeetMessage(base({ user: user(['moved_view']) }))).toEqual({ kind: 'moved', key: 'moved_board_actions' })
  })

  it('a column tip and a Moved here note never show together: dismissing the note ends the visit, the tip waits', () => {
    // The note claims the visit; dismissing it in that visit leaves nothing, not the tip that was waiting behind it.
    expect(pickFirstMeetMessage(base({ visit: { shown: 'moved_board_actions' }, localDismissed: new Set(['moved_board_actions']) }))).toBeNull()
    // Nor does View follow in the same visit: one first-meet message per visit.
    expect(pickFirstMeetMessage(base({ visit: { shown: 'moved_board_actions' }, user: user(['moved_board_actions']) }))).toBeNull()
    // A visit a tip already claimed shows only the tip, even though a note is now eligible.
    expect(pickFirstMeetMessage(base({ visit: { shown: 'tip_tracks' } }))).toMatchObject({ kind: 'tip', key: 'tip_tracks' })
  })

  it('a note whose trigger is not drawn is not a candidate, so it never claims the visit', () => {
    expect(pickFirstMeetMessage(base({ boardActionsOnScreen: false }))).toMatchObject({ kind: 'tip' })
    expect(pickFirstMeetMessage(base({ user: user(['moved_board_actions']), viewMenuOnScreen: false }))).toMatchObject({ kind: 'tip' })
    expect(pickFirstMeetMessage(base({ boardActionsOnScreen: undefined, viewMenuOnScreen: undefined, role: 'viewer' }))).toBeNull()
  })

  it('nothing while the tour runs, and nothing for an account the server lists as never having known the old toolbar', () => {
    expect(pickFirstMeetMessage(base({ tourRunning: true }))).toBeNull()
    // dismissed_notices from a server whose upgrade marker postdates the account (or is unknown).
    const newcomer = user(['moved_board_actions', 'moved_view', 'upgrade_line', 'upgrade_line_admin'])
    expect(pickFirstMeetMessage(base({ user: newcomer, role: 'admin' }))).toBeNull()
    // Fail closed: a server that sends no dismissed_notices.
    expect(pickFirstMeetMessage(base({ user: { id: 7 } as unknown as User }))).toBeNull()
  })

  it('the upgrade line, when live, still comes before the notes', () => {
    const staleOwn = col(5, { staleness_source: 'column' as Column['staleness_source'] })
    expect(pickFirstMeetMessage(base({ board: board([staleOwn]), upgradeLinesLive: true }))).toEqual({ kind: 'upgrade', key: 'upgrade_line' })
  })
})

describe('useFirstMeetMessage — Moved here notes (#3127)', () => {
  beforeEach(() => { sessionStorage.clear(); mockDismiss.mockReset().mockResolvedValue(undefined) })

  it('retiring the note stores it on the account and the visit shows nothing else; held back by the tour, it is not spent', () => {
    let clear!: () => void
    act(() => { clear = markOnboardingTourRunning() })
    const args = { board: board([col(1), tracked]), currentUser: user(), role: 'member' as const, demoMode: false, showSubColumns: true, hiddenColumnIds: new Set<number>(), collapsedColumnIds: new Set<number>(), boardActionsOnScreen: true, viewMenuOnScreen: true }
    const { result } = renderHook(() => useFirstMeetMessage(args))
    expect(result.current.message).toBeNull()
    expect(sessionStorage.getItem('visiban:first-meet-visit:7')).not.toContain('moved_board_actions')
    act(() => clear())
    expect(result.current.message).toEqual({ kind: 'moved', key: 'moved_board_actions' })
    act(() => result.current.retire('moved_board_actions'))
    expect(mockDismiss).toHaveBeenCalledWith('moved_board_actions')
    expect(result.current.message).toBeNull()
  })
})

describe('Moved here copy (#3127)', () => {
  it('an admin gets the issue copy, with Board settings shortcut as the menu renders it', () => {
    expect(boardActionsMovedText(ADMIN_ITEMS, false)).toBe('Rename board, Board settings (⌘,), Export board and Full history are in Board actions now.')
    expect(boardActionsMovedText(ADMIN_ITEMS.map((i) => (i.id === 'board-settings' ? { ...i, shortcut: 'Ctrl+,' } : i)), false))
      .toContain('Board settings (Ctrl+,)')
  })

  it('a member is only told about what their menu holds', () => {
    const member = ADMIN_ITEMS.filter((i) => i.id !== 'rename-board' && i.id !== 'board-settings')
    expect(boardActionsMovedText(member, false)).toBe('Export board and Full history are in Board actions now.')
    expect(boardActionsMovedText(member.filter((i) => i.id !== 'export-board'), false)).toBe('Full history is in Board actions now.')
  })

  it('names nothing, so no note, when none of the items apply', () => {
    expect(boardActionsMovedText([], false)).toBeNull()
    expect(boardActionsMovedText([{ id: 'other', label: 'Other' }], true)).toBeNull()
  })

  it('no shortcut hints on a phone', () => {
    expect(boardActionsMovedText(ADMIN_ITEMS, true)).toBe('Rename board, Board settings, Export board and Full history are in Board actions now.')
    expect(viewMovedText(['cards', 'children', 'matrix'], false)).toBe('Cards, Children and Matrix are under Show as in View now. Press M to switch. Visiban remembers your choice for each board.')
    // Relations never sat outside View (#1387), so it did not move.
    expect(viewMovedText(['cards', 'matrix', 'relations'], true)).toBe(viewMovedText(['cards', 'matrix'], true))
    expect(viewMovedText(['cards', 'matrix'], true)).toBe('Cards and Matrix are under Show as in View now. Visiban remembers your choice for each board.')
  })
})

function NoteHarness({ phone = false, onDismiss = vi.fn() }: { phone?: boolean; onDismiss?: () => void }) {
  const [up, setUp] = useState(true)
  return (
    <div className="relative">
      <button type="button" aria-haspopup="menu">Board actions</button>
      <button type="button">Elsewhere</button>
      {up && <MovedHereNote id="moved_board_actions" text="Text" phone={phone} onDismiss={() => { onDismiss(); setUp(false) }} />}
    </div>
  )
}

describe('MovedHereNote (#3127)', () => {
  it('never takes focus on show, and says so', () => {
    const before = document.activeElement
    render(<NoteHarness />)
    expect(document.activeElement).toBe(before)
    expect(screen.getByRole('status')).toHaveTextContent('Moved here')
    expect(screen.getByText("Doesn't take focus · Esc closes")).toBeTruthy()
  })

  it('Got it is the Quiet button and gives focus back to the trigger, not the page', async () => {
    const onDismiss = vi.fn()
    render(<NoteHarness onDismiss={onDismiss} />)
    const gotIt = screen.getByRole('button', { name: 'Got it' })
    expect(gotIt.className).toContain(BUTTON_VARIANT_CLASSES.quiet)
    gotIt.focus()
    await userEvent.keyboard('{Enter}')
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('status')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Board actions' }))
  })

  it('Esc dismisses it; from inside the note focus goes to the trigger, from elsewhere focus stays put', () => {
    const first = render(<NoteHarness />)
    screen.getByRole('button', { name: 'Got it' }).focus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('status')).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Board actions' }))
    first.unmount()
    render(<NoteHarness />)
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' })
    elsewhere.focus()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('status')).toBeNull()
    expect(document.activeElement).toBe(elsewhere)
  })

  it('on a phone: right-aligned and no Esc hint', () => {
    const { unmount } = render(<NoteHarness phone />)
    expect(screen.getByRole('status').dataset.align).toBe('right')
    expect(screen.getByText("Doesn't take focus")).toBeTruthy()
    expect(screen.queryByText(/Esc closes/)).toBeNull()
    unmount()
    render(<NoteHarness />)
    expect(screen.getByRole('status').dataset.align).toBe('left')
  })

  it('View: opening the menu calls onOpened and the note hides while open', async () => {
    const onOpened = vi.fn()
    render(
      <BoardViewMenu
        presetPicker={<span />} overlayPicker={<span />} density="standard" onDensityChange={vi.fn()}
        cardLayout="expanded" onCardLayoutChange={vi.fn()} allColumnsCollapsed={false} allColumnsExpanded
        onCollapseColumns={vi.fn()} onExpandColumns={vi.fn()} showArchived={false} onToggleArchived={vi.fn()}
        movedHereNote={<MovedHereNote id="moved_view" text="Text" phone={false} onDismiss={vi.fn()} />} onOpened={onOpened}
      />,
    )
    expect(screen.getByRole('status', { name: /Moved here/ })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'View' }))
    expect(onOpened).toHaveBeenCalled()
    expect(screen.queryByTestId('moved-here-moved_view')).toBeNull()
  })
})

describe('BoardChromeMenu hint is held, unseen, behind the tour or a first-meet message (#3127)', () => {
  const props = { view: 'board' as const, showLens: false, canExport: true, isAdmin: true, open: false, onOpenChange: vi.fn(), onView: vi.fn(), onShowTabs: vi.fn() }
  beforeEach(() => sessionStorage.clear())

  it('draws nothing and spends nothing while held, then shows and is spent once released', () => {
    const { rerender } = render(<BoardChromeMenu {...props} holdHint />)
    expect(screen.queryByText(CHROME_HINT_TEXT)).toBeNull()
    expect(sessionStorage.getItem(CHROME_HINT_SEEN_KEY)).toBeNull()
    rerender(<BoardChromeMenu {...props} holdHint={false} />)
    expect(screen.getByText(CHROME_HINT_TEXT)).toBeTruthy()
    expect(sessionStorage.getItem(CHROME_HINT_SEEN_KEY)).toBe('true')
  })
})
