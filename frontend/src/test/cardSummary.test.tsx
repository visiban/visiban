import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, waitFor, within, act, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError } from 'axios'
import { isCardSheetKey } from '../utils/keyboard'
import { ToastProvider } from '../contexts/ToastContext'
import CardSummary from '../components/Card/CardSummary'
import type { BoardFull, Card } from '../types'
import { findFilledAlert, filledAlert, filledAlerts } from "./findAlert";
import { pickOption, optionTexts } from './pickOption'
import { reportedByMoveForm, takeMoveOrigin } from '../utils/refusalOrigin'
import type { MoveBlockedError } from '../hooks/useBoard'

const updateCard = vi.fn()
vi.mock('../api/cards', () => ({
  updateCard: (...a: unknown[]) => updateCard(...a),
}))

const DAY = 86_400_000
const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString()

const board = {
  id: 1,
  columns: [
    { id: 1, name: 'Prospect', position: 0 }, { id: 2, name: 'Qualified', position: 1 }, { id: 3, name: 'Discovery', position: 2 },
  ],
  swimlanes: [{ id: 5, name: 'North America' }, { id: 6, name: 'APAC' }],
  cards: [],
  custom_field_definitions: [
    { id: 1, name: 'Deal value', field_type: 'text', choices: [], position: 0, show_on_card: true },
    { id: 2, name: 'Notes', field_type: 'text', choices: [], position: 1, show_on_card: false },
  ],
} as unknown as BoardFull

const card = {
  id: 9, column: 2, swimlane: 5, title: 'Sakura Electronics', description: '<p>100-Seat Board</p>', due_date: null, assignee: null,
  is_stale: true, last_moved_at: iso(39), version: 3, created_at: iso(53),
  custom_field_values: [{ field_definition: 1, value: '$52,000' }], labels: [],
} as unknown as Card


function setup(over: Partial<Parameters<typeof CardSummary>[0]> = {}) {
  const props = { card, board, canEdit: true, onClose: vi.fn(), onOpenCard: vi.fn(), onMoveCard: vi.fn().mockResolvedValue({ ok: true }), ...over }
  render(<CardSummary {...props} />)
  return props
}

describe('CardSummary', () => {
  it('keeps "Last moved" ticking on a quiet board (#3375)', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    try {
      setup({ card: { ...card, last_moved_at: new Date().toISOString() } as Card })
      expect(screen.getByText('just now')).toBeInTheDocument()
      act(() => { vi.advanceTimersByTime(5 * 60_000) })
      expect(screen.getByText('5m ago')).toBeInTheDocument()
    } finally { cleanup(); vi.useRealTimers() }
  })

  it('is docked at the right edge by default in jsdom (no card element to anchor to), with the dock toggle', () => {
    setup()
    const sheet = screen.getByTestId('card-summary')
    expect(sheet).toHaveAttribute('data-sheet-mode', 'docked')
    expect(sheet.className).toContain('w-[400px]')
    expect(sheet.className).toContain('right-0')
    expect(screen.getByTestId('card-sheet-dock-toggle')).toHaveAttribute('aria-label', 'Dock to edge')
  })

  it('renders stage chips as rounded rectangles, not pills', () => {
    setup()
    const chip = screen.getByTestId('card-summary').querySelector('[aria-current="step"]') as HTMLElement
    expect(chip.className).toContain('rounded-md')
    expect(chip.className).not.toContain('rounded-full')
  })


  it('hides the pinned note when the board has no custom fields', () => {
    setup({ board: { ...board, custom_field_definitions: [] } as unknown as BoardFull })
    expect(screen.queryByText(/pinned to the card/)).not.toBeInTheDocument()
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('says until when a waiting card waits and on what, instead of the stale banner (#1842)', () => {
    const until = `${new Date().getUTCFullYear() + 1}-01-15`
    setup({ card: { ...card, blocked_at: iso(5), blocked_reason: 'Legal review', blocked_until: until } })
    expect(screen.queryByTestId('card-summary-banner')).toBeNull()
    const line = screen.getByTestId('card-summary-waiting')
    expect(line).toHaveTextContent(/^Waiting until Jan 15, \d{4} · 39d idle/)
    expect(line).toHaveTextContent('Waiting on Legal review')
  })

  it('shows lane, title, banner, status strip, every field with Not set, and the pinned note', async () => {
    setup()
    expect(screen.queryByText('Loading history...')).toBeNull()
    expect(screen.queryByText('Time in each column')).toBeNull()
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'false')
    expect(screen.getByRole('heading', { name: 'Sakura Electronics' })).toBeInTheDocument()
    expect(screen.getByText('North America')).toBeInTheDocument()
    expect(screen.getByTestId('card-summary-banner')).toHaveTextContent('In Qualified for 39 days')
    const strip = screen.getByTestId('card-summary-strip')
    expect(within(strip).getByText('Qualified').closest('[aria-current]')).toHaveAttribute('aria-current', 'step')
    expect(within(strip).getByText('Prospect')).toBeInTheDocument()
    expect(within(strip).getByText('Discovery')).toBeInTheDocument()
    expect(screen.getByText('1 of 2 pinned to the card')).toBeInTheDocument()
    expect(screen.getByText('Deal value')).toBeInTheDocument()
    // Notes, Assignee, Due date are empty.
    expect(screen.getAllByText('Not set')).toHaveLength(3)
  })


  it('shows a banner for an overdue card in preference to stale', () => {
    setup({ card: { ...card, due_date: '2020-01-01' } })
    expect(screen.getByTestId('card-summary-banner')).toHaveTextContent('Was due')
  })

  it('a planned child with a passed date gets no Was due banner (#2371)', () => {
    setup({ card: { ...card, due_date: '2020-01-01', planned: true, is_stale: false } })
    expect(screen.queryByTestId('card-summary-banner')).toBeNull()
  })

  it('a released child counts its idle days from the release (#2371)', () => {
    const released = new Date(Date.now() - 3 * 86_400_000 - 3_600_000).toISOString()
    setup({ card: { ...card, due_date: null, is_stale: true, last_moved_at: '2020-01-01T00:00:00Z', planned_released_at: released } })
    expect(screen.getByTestId('card-summary-banner')).toHaveTextContent('In Qualified for 3 days')
  })


  // #2608: the history fetches can land a task later than the first render on a loaded runner.









  it('focuses Open card on open; Escape and Close call onClose', async () => {
    const p = setup()
    expect(screen.getByRole('button', { name: 'Open card' })).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(p.onClose).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: 'Close summary' }))
    expect(p.onClose).toHaveBeenCalledTimes(2)
  })

  it('closes on a click in board space but not on a card or inside the sheet', async () => {
    const p = setup()
    const space = document.body.appendChild(document.createElement('div'))
    space.setAttribute('data-board-scroll', '')
    const inner = space.appendChild(document.createElement('div'))
    const faceHost = space.appendChild(document.createElement('div'))
    faceHost.setAttribute('data-card-id', '4')
    await userEvent.click(faceHost)
    await userEvent.click(screen.getByRole('heading', { name: 'Sakura Electronics' }))
    expect(p.onClose).not.toHaveBeenCalled()
    await userEvent.click(inner)
    expect(p.onClose).toHaveBeenCalledTimes(1)
    space.remove()
  })

  it('Open card hands the card off', async () => {
    const p = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Open card' }))
    expect(p.onOpenCard).toHaveBeenCalledWith(card)
  })

  it('opening the Move form moves focus to its Column field, since the button unmounts (#2892)', async () => {
    setup()
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    expect(screen.getByLabelText(/, Column$/)).toHaveFocus()
  })

  it('Move reuses the move action, appends to the cell, and closes on success', async () => {
    const p = setup()
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    pickOption(screen.getByLabelText(/, Column$/), 'Discovery')
    await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
    expect(p.onMoveCard).toHaveBeenCalledWith(9, 3, 5, 9999)
    await waitFor(() => expect(screen.queryByTestId('card-summary-move-form')).not.toBeInTheDocument())
  })

  it('Move is a no-op for the same location, and Escape closes only the form first', async () => {
    const p = setup()
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
    expect(p.onMoveCard).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByTestId('card-summary-move-form')).not.toBeInTheDocument()
    expect(p.onClose).not.toHaveBeenCalled()
  })

  // #3480: the pickers hold "no choice yet" until the person picks, and that means the card's own place.
  describe('a card moved by someone else while the Move form is open (#3480)', () => {
    const openThenMoved = async (moved: Partial<Card>, pick?: () => void) => {
      const props = { card, board, canEdit: true, onClose: vi.fn(), onOpenCard: vi.fn(), onMoveCard: vi.fn().mockResolvedValue({ ok: true }) }
      const { rerender } = render(<CardSummary {...props} />)
      await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
      pick?.()
      rerender(<CardSummary {...props} card={{ ...card, version: 4, ...moved } as Card} />)
      return props
    }

    it('an untouched form shows its new place and moves nothing', async () => {
      const p = await openThenMoved({ column: 3, swimlane: 6 })
      expect(screen.getByLabelText('Discovery, Column')).toHaveTextContent('Discovery')
      expect(screen.getByLabelText('APAC, Swimlane')).toHaveTextContent('APAC')
      await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
      expect(p.onMoveCard).not.toHaveBeenCalled()
      expect(screen.queryByTestId('card-summary-move-form')).not.toBeInTheDocument()
    })

    it('picking only a swimlane keeps the column the card is in now', async () => {
      const p = await openThenMoved({ column: 3 }, () => pickOption(screen.getByLabelText(/, Swimlane$/), 'APAC'))
      await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
      expect(p.onMoveCard).toHaveBeenCalledWith(9, 3, 6, 9999)
    })

    it('picking only a column keeps the swimlane the card is in now', async () => {
      const p = await openThenMoved({ swimlane: 6 }, () => pickOption(screen.getByLabelText(/, Column$/), 'Prospect'))
      await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
      expect(p.onMoveCard).toHaveBeenCalledWith(9, 1, 6, 9999)
    })

    it('a picked place is kept, even when the card leaves it', async () => {
      const p = await openThenMoved({ column: 3 }, () => pickOption(screen.getByLabelText(/, Column$/), 'Qualified'))
      await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
      expect(p.onMoveCard).toHaveBeenCalledWith(9, 2, 5, 9999)
    })

    it('a pick does not outlive the form: reopened, it starts at the card\'s own place', async () => {
      const p = await openThenMoved({ column: 3 }, () => pickOption(screen.getByLabelText(/, Column$/), 'Prospect'))
      await userEvent.keyboard('{Escape}')
      await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
      await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
      expect(p.onMoveCard).not.toHaveBeenCalled()
    })
  })

  it('shows a refused or thrown move inline', async () => {
    const p = setup({ onMoveCard: vi.fn().mockResolvedValueOnce({ ok: false, error: new Error('limit') }).mockRejectedValueOnce(new Error('boom')) })
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    pickOption(screen.getByLabelText(/, Swimlane$/), 'APAC')
    await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Card could not be moved'))
    pickOption(screen.getByLabelText(/, Column$/), 'Prospect')
    expect((filledAlerts()[0] ?? null)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Card could not be moved'))
    expect(p.onMoveCard).toHaveBeenCalledTimes(2)
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  })

  it('Move earlier / Move later reorder within the cell through onMoveCard, disabled at the ends (#2277)', async () => {
    // Raw slots (cellOrderOf): the previous card's position, the next card's + 1.
    // Not index +/- 1: index + 1 (here 2) is the server's no-op on a same-cell move.
    const p = setup({ cellOrder: { index: 1, count: 3, earlier: 4, later: 8 } })
    await userEvent.click(screen.getByRole('button', { name: 'Move earlier' }))
    expect(p.onMoveCard).toHaveBeenLastCalledWith(9, 2, 5, 4)
    await userEvent.click(screen.getByRole('button', { name: 'Move later' }))
    expect(p.onMoveCard).toHaveBeenLastCalledWith(9, 2, 5, 8)
  })

  it('marks Move earlier unavailable on the first card, focusable and inert', async () => {
    const p = setup({ cellOrder: { index: 0, count: 2, earlier: null, later: 2 } })
    const earlier = screen.getByRole('button', { name: 'Move earlier' })
    expect(earlier).toHaveAttribute('aria-disabled', 'true')
    expect(earlier).not.toBeDisabled()
    expect(screen.getByRole('button', { name: 'Move later' })).not.toHaveAttribute('aria-disabled')
    await userEvent.click(earlier)
    expect(p.onMoveCard).not.toHaveBeenCalled()
  })

  // jsdom does not blur a disabled button, so the attributes are what is asserted (#2611).
  it('keeps both steps focusable while a step is pending, and sends only one', async () => {
    let answer!: (r: { ok: true }) => void
    const p = setup({ cellOrder: { index: 1, count: 3, earlier: 4, later: 8 }, onMoveCard: vi.fn().mockReturnValue(new Promise((resolve) => { answer = resolve })) })
    const earlier = screen.getByRole('button', { name: 'Move earlier' })
    const later = screen.getByRole('button', { name: 'Move later' })
    await userEvent.click(earlier)
    for (const step of [earlier, later]) {
      expect(step).toHaveAttribute('aria-disabled', 'true')
      expect(step).not.toBeDisabled()
    }
    await userEvent.click(earlier)
    await userEvent.click(later)
    expect(p.onMoveCard).toHaveBeenCalledTimes(1)
    await act(async () => answer({ ok: true }))
    expect(earlier).not.toHaveAttribute('aria-disabled')
  })

  it('keeps focus on Move card through a pending move that fails, and sends only one (#2611)', async () => {
    let answer!: (r: { ok: false; error: unknown }) => void
    const p = setup({ onMoveCard: vi.fn().mockReturnValue(new Promise((resolve) => { answer = resolve })) })
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    pickOption(screen.getByLabelText(/, Column$/), 'Discovery')
    await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
    const submit = screen.getByRole('button', { name: 'Moving...' })
    expect(submit).toHaveAttribute('aria-disabled', 'true')
    expect(submit).not.toBeDisabled()
    await userEvent.click(submit)
    expect(p.onMoveCard).toHaveBeenCalledTimes(1)
    await act(async () => answer({ ok: false, error: new Error('nope') }))
    expect(submit).toHaveFocus()
    expect(submit).not.toHaveAttribute('aria-disabled')
  })

  it('shows the chosen column\'s rules under the native select, as its description (#3211)', async () => {
    // effective_staleness_threshold_days null: a never-stale column, so Qualified has no rules at all.
    const ruled = { ...board, columns: [
      { id: 1, name: 'Prospect', position: 0 },
      { id: 2, name: 'Qualified', position: 1, effective_staleness_threshold_days: null },
      { id: 3, name: 'Discovery', position: 2, wip_limit: 4, effective_staleness_threshold_days: null },
    ] } as unknown as BoardFull
    setup({ board: ruled })
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    const select = screen.getByRole('combobox', { name: /, Column$/ })
    // The card's own column first; a column with nothing set still has a line.
    expect(screen.getByTestId('summary-move-rules')).toHaveTextContent('No rules')
    pickOption(select, 'Discovery')
    expect(screen.getByTestId('summary-move-rules')).toHaveTextContent(/^WIP limit 4$/)
    expect(select).toHaveAccessibleDescription(expect.stringContaining('WIP limit 4'))
    // The option text stays the column name: a phone's native picker clips long options.
    expect(optionTexts(select)).toContain('Discovery')
    expect(screen.getByTestId('summary-move-rules')).toHaveClass('break-words')
  })

  it('offline: a Move form already open closes, returns focus to Move, and sends nothing (#2325)', async () => {
    const props = { card, board, canEdit: true, onClose: vi.fn(), onOpenCard: vi.fn(), onMoveCard: vi.fn().mockResolvedValue({ ok: true }) }
    const { rerender } = render(<CardSummary {...props} />)
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    expect(screen.getByTestId('card-summary-move-form')).toBeInTheDocument()
    rerender(<CardSummary {...props} movesPaused />)
    // Focus is read inside the callback: it moves in the commit that remounts Move (#2611).
    let focused: Element | null = null
    await waitFor(() => {
      expect(screen.queryByTestId('card-summary-move-form')).not.toBeInTheDocument()
      focused = document.activeElement
    })
    expect(focused).toBe(screen.getByRole('button', { name: /^Move to/ }))
    expect(props.onMoveCard).not.toHaveBeenCalled()
  })

  it('offline: Move and both steps are disabled, with the reason in text (#2325)', async () => {
    const p = setup({ movesPaused: true, cellOrder: { index: 1, count: 3, earlier: 4, later: 8 } })
    const move = screen.getByRole('button', { name: /^Move to/ })
    expect(move).toHaveAttribute('aria-disabled', 'true')
    expect(move).toHaveAccessibleDescription('Moves are paused while the board is offline.')
    await userEvent.click(move)
    expect(screen.queryByLabelText(/, Column$/)).not.toBeInTheDocument()
    for (const name of ['Move earlier', 'Move later']) {
      const step = screen.getByRole('button', { name })
      expect(step).toHaveAttribute('aria-disabled', 'true')
      expect(step).not.toBeDisabled()
      expect(step).toHaveAccessibleDescription('Moves are paused while the board is offline.')
      await userEvent.click(step)
    }
    expect(p.onMoveCard).not.toHaveBeenCalled()
  })

  it('offers no reorder alone in the cell', () => {
    setup({ cellOrder: { index: 0, count: 1, earlier: null, later: null } })
    expect(screen.queryByTestId('card-summary-reorder')).not.toBeInTheDocument()
  })

  it('hides reorder from a viewer and on the grid (no cellOrder)', () => {
    const { unmount } = render(<span />)
    unmount()
    setup({ canEdit: false, cellOrder: { index: 0, count: 2, earlier: null, later: 2 } })
    expect(screen.queryByTestId('card-summary-reorder')).not.toBeInTheDocument()
  })

  it('shows a refused or thrown reorder inline', async () => {
    setup({ cellOrder: { index: 1, count: 2, earlier: 0, later: null }, onMoveCard: vi.fn().mockResolvedValueOnce({ ok: false, error: new Error('limit') }).mockRejectedValueOnce(new Error('boom')) })
    await userEvent.click(screen.getByRole('button', { name: 'Move earlier' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Card could not be moved'))
    await userEvent.click(screen.getByRole('button', { name: 'Move earlier' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Card could not be moved'))
  })

  it('hides Move for a viewer', () => {
    setup({ canEdit: false })
    expect(screen.queryByRole('button', { name: /^Move to/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open card' })).toBeInTheDocument()
  })

  it('shows description text with entities decoded and never injects markup', () => {
    setup({ card: { ...card, description: '<p>Terms &amp; Conditions <b>apply</b></p><img src=x onerror="window.__peekXss=1">' } })
    expect(screen.getByText('Terms & Conditions apply')).toBeInTheDocument()
    expect((window as unknown as { __peekXss?: number }).__peekXss).toBeUndefined()
  })

  describe('click-catcher (same rules as the card detail sheet)', () => {
    function boardSpace() {
      const space = document.body.appendChild(document.createElement('div'))
      space.setAttribute('data-board-scroll', '')
      const cell = space.appendChild(document.createElement('div'))
      const add = cell.appendChild(document.createElement('button'))
      const onAdd = vi.fn()
      add.addEventListener('click', onAdd)
      return { space, cell, add, onAdd }
    }

    it('consumes the dismissing click on board space so "+ Add card" does not also fire', async () => {
      const p = setup()
      const { space, add, onAdd } = boardSpace()
      await userEvent.click(add)
      expect(p.onClose).toHaveBeenCalledTimes(1)
      expect(onAdd).not.toHaveBeenCalled()
      space.remove()
    })

    it('does not let the press move focus off the sheet (so focus can return to the card)', () => {
      setup()
      const { space, cell } = boardSpace()
      cell.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      const notCanceled = cell.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
      expect(notCanceled).toBe(false)
      space.remove()
    })

    it('keeps focus off the board: a press on this card\'s own face is default-prevented, another card\'s is not', () => {
      setup()
      const { space, cell } = boardSpace()
      const own = cell.appendChild(document.createElement('div'))
      own.setAttribute('data-card-id', String(card.id))
      const other = cell.appendChild(document.createElement('div'))
      other.setAttribute('data-card-id', '4')
      own.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      expect(own.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))).toBe(false)
      other.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      expect(other.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))).toBe(true)
      space.remove()
    })

    it('does not close when the press started in the sheet and ended on the board (text selection)', () => {
      const p = setup()
      const { space, cell } = boardSpace()
      screen.getByRole('heading', { name: 'Sakura Electronics' }).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      cell.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
      expect(p.onClose).not.toHaveBeenCalled()
      space.remove()
    })

    it('does not close for a non-primary button', () => {
      const p = setup()
      const { space, cell } = boardSpace()
      cell.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 }))
      cell.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }))
      expect(p.onClose).not.toHaveBeenCalled()
      space.remove()
    })
  })

  describe('focus after the Move form closes (#2611)', () => {
    const open = async () => {
      await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    }
    // Read focus inside the callback that finds the form gone: a deferred move fails here.
    const expectMoveFocused = () => waitFor(() => {
      expect(screen.queryByTestId('card-summary-move-form')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /^Move to/ })).toHaveFocus()
    })

    it('hands focus to Move after a successful move', async () => {
      setup()
      await open()
      pickOption(screen.getByLabelText(/, Column$/), 'Discovery')
      await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
      await expectMoveFocused()
    })

    it('leaves focus where the user went while the move was in flight', async () => {
      let answer: (r: { ok: true }) => void = () => {}
      setup({ onMoveCard: vi.fn(() => new Promise<{ ok: true }>((resolve) => { answer = resolve })) })
      await open()
      pickOption(screen.getByLabelText(/, Column$/), 'Discovery')
      await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
      screen.getByRole('button', { name: 'Open card' }).focus()
      await act(async () => { answer({ ok: true }) })
      expect(screen.queryByTestId('card-summary-move-form')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Open card' })).toHaveFocus()
    })

    it('hands focus to Move after a same-place no-op, Cancel and Escape', async () => {
      setup()
      await open()
      await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
      await expectMoveFocused()
      await open()
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      await expectMoveFocused()
      await open()
      screen.getByLabelText(/, Column$/).focus()
      await userEvent.keyboard('{Escape}')
      await expectMoveFocused()
    })
  })

  describe('soft WIP limit override', () => {
    const axiosRefusal = (data: object) =>
      new AxiosError('conflict', 'ERR_BAD_REQUEST', undefined, undefined, { status: 409, data } as never)
    const softRefusal = () => axiosRefusal({ code: 'wip_limit_exceeded', column_name: 'Prospect', wip_limit: 2, current_count: 2 })
    const adminBoard = { ...board, current_user_role: 'admin' } as unknown as BoardFull

    async function refuse(over: Partial<Parameters<typeof CardSummary>[0]>) {
      const p = setup({
        board: adminBoard,
        onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: softRefusal() }),
        ...over,
      })
      await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
      pickOption(screen.getByLabelText(/, Column$/), 'Prospect')
      await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
      await findFilledAlert()
      return p
    }

    it('words an entry-requirements refusal as unmet requirements, not a limit (#1923)', async () => {
      await refuse({
        onMoveCard: vi.fn().mockResolvedValue({
          ok: false,
          error: axiosRefusal({ code: 'entry_requirements_unmet', column_name: 'Proposal', unmet: [] }),
        }),
      })
      expect(filledAlert()).toHaveTextContent('"Proposal" has entry requirements this card doesn\'t meet.')
      expect(filledAlert()).not.toHaveTextContent(/has reached its limit/)
    })

    describe('entry refusal parity with the Move popover (#2571 item 4)', () => {
      const unmet = [{
        requirement_uid: 'r1', operator: 'filled', operand: null, field_uid: 'f-owner', field_name: 'Owner',
        field_set_uid: null, field_set_name: null,
      }]
      const entry = (mode: 'block' | 'hard' = 'block', also: string[] = []) => axiosRefusal({
        code: 'entry_requirements_unmet', detail: 'x', column_name: 'Proposal', mode, unmet, also,
      })

      it('lists what is unmet, with the WIP Also: line', async () => {
        await refuse({ onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: entry('block', ['Proposal is at its WIP limit (4/4).']) }) })
        const needs = screen.getByTestId('summary-entry-needs')
        expect(needs).toHaveTextContent(/^Needs: Owner/)
        expect(needs).toHaveTextContent('Also: Proposal is at its WIP limit (4/4).')
      })

      it('without a dialog host, Fill in opens the card', async () => {
        const p = await refuse({ onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: entry() }) })
        await userEvent.click(screen.getByRole('button', { name: 'Fill in' }))
        expect(p.onOpenCard).toHaveBeenCalledWith(card)
      })

      it('Fill in opens the fill dialog for the refused target column, not the card (#2571)', async () => {
        const onEntryFillIn = vi.fn()
        const p = await refuse({ onEntryFillIn, onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: entry() }) })
        await userEvent.click(screen.getByRole('button', { name: 'Fill in' }))
        expect(onEntryFillIn).toHaveBeenCalledWith({ cardId: card.id, columnId: expect.any(Number), swimlaneId: card.swimlane, position: 9999, columnName: 'Proposal', unmet })
        // The same cell the refused Move named.
        const [, columnId, swimlaneId] = vi.mocked(p.onMoveCard!).mock.calls[0]
        expect(onEntryFillIn.mock.calls[0][0]).toMatchObject({ columnId, swimlaneId })
        expect(p.onOpenCard).not.toHaveBeenCalled()
        expect(screen.queryByTestId('card-summary-move-form')).not.toBeInTheDocument()
      })

      it('the Move form marks itself an inline reporter, and stacks Fill in above the override (#2571)', async () => {
        await refuse({ onForceMoveCard: vi.fn(), onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: entry() }) })
        expect(screen.getByTestId('card-summary-move-form')).toHaveAttribute('data-move-popover', '')
        const fill = screen.getByRole('button', { name: 'Fill in' })
        const stack = fill.parentElement!
        expect(stack).toHaveClass('flex', 'flex-col', 'items-start', 'gap-1')
        expect(stack).toContainElement(screen.getByRole('button', { name: 'Move anyway (admin override)' }))
      })

      it('an admin override past entry requirements asks for a reason first', async () => {
        const onForceMoveCard = vi.fn().mockResolvedValue({ ok: true })
        await refuse({ onForceMoveCard, onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: entry() }) })
        await userEvent.click(screen.getByRole('button', { name: 'Move anyway (admin override)' }))
        expect(onForceMoveCard).not.toHaveBeenCalled()
        await userEvent.type(screen.getByLabelText('Reason (required)'), 'Signed')
        await userEvent.click(screen.getByRole('button', { name: 'Move anyway' }))
        expect(onForceMoveCard).toHaveBeenCalledWith(9, 1, 5, 9999, undefined, 'Signed')
      })

      it('a Hard column offers no override and says so', async () => {
        await refuse({ onForceMoveCard: vi.fn(), onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: entry('hard') }) })
        expect(screen.queryByRole('button', { name: /Move anyway/ })).not.toBeInTheDocument()
        expect(screen.getByText("No one can override this column's requirements. Change them in Column settings.")).toBeInTheDocument()
      })

      it('tells a member who cannot override who can, tied to Move card (#3626)', async () => {
        await refuse({ board: { ...board, current_user_role: 'member' } as unknown as BoardFull, onForceMoveCard: vi.fn(), onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: entry() }) })
        const line = screen.getByText('A board admin can move it anyway.')
        expect(screen.getByRole('button', { name: 'Move card' })).toHaveAttribute('aria-describedby', line.id)
      })

      it('a forced move refused again by a Hard column closes the reason box', async () => {
        const onForceMoveCard = vi.fn().mockResolvedValue({ ok: false, error: entry('hard') })
        await refuse({ onForceMoveCard, onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: entry() }) })
        await userEvent.click(screen.getByRole('button', { name: 'Move anyway (admin override)' }))
        await userEvent.type(screen.getByLabelText('Reason (required)'), 'Signed')
        await userEvent.click(screen.getByRole('button', { name: 'Move anyway' }))
        await waitFor(() => expect(screen.queryByLabelText('Reason (required)')).not.toBeInTheDocument())
        expect(screen.getByText("No one can override this column's requirements. Change them in Column settings.")).toBeInTheDocument()
      })
    })

    it('offers Move anyway to an admin, forcing the form target, and closes on success', async () => {
      const onForceMoveCard = vi.fn().mockResolvedValue({ ok: true })
      await refuse({ onForceMoveCard })
      expect(filledAlert()).toHaveTextContent('"Prospect" has reached its limit')
      await userEvent.click(screen.getByRole('button', { name: /Move anyway/ }))
      expect(onForceMoveCard).toHaveBeenCalledWith(9, 1, 5, 9999)
      await waitFor(() => expect(screen.queryByTestId('card-summary-move-form')).not.toBeInTheDocument())
    })

    // #3480: "Move anyway" must never force the card into a place that was not the one refused.
    it.each([
      ['swimlane', { swimlane: 6 }, false],
      ['swimlane, with the reason box open', { swimlane: 6 }, true],
    ])('a teammate moving the card to another %s clears the refusal and its override', async (_name, moved, openReason) => {
      const me = { id: 7, username: 'ada', display_name: 'Ada', avatar_url: '' }
      const mine = { ...card, assignee: me, assigned_by: 9 } as unknown as Card
      const props = {
        card: mine, board: { ...board, current_user_role: 'member', allow_assignee_override: true } as unknown as BoardFull, currentUserId: 7, canEdit: true,
        onClose: vi.fn(), onOpenCard: vi.fn(), onForceMoveCard: vi.fn(), onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: softRefusal() }),
      }
      const { rerender } = render(<CardSummary {...props} />)
      await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
      pickOption(screen.getByLabelText(/, Column$/), 'Prospect')
      await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
      const override = await screen.findByRole('button', { name: /^Move anyway/ })
      if (openReason) await userEvent.click(override)
      else override.focus()
      rerender(<CardSummary {...props} card={{ ...mine, version: 4, ...moved } as Card} />)
      expect((filledAlerts()[0] ?? null)).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /^Move anyway/ })).not.toBeInTheDocument()
      expect(screen.queryByLabelText('Reason (required)')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Move card' })).toHaveFocus()
    })

    it.each(['move', 'forced move'])('drops a refused %s that answers after a teammate moved the card (#3480)', async (which) => {
      let answer!: (r: { ok: false; error: unknown }) => void
      let mark!: ReturnType<typeof takeMoveOrigin>
      const pending = vi.fn(() => { mark = takeMoveOrigin(); return new Promise((resolve) => { answer = resolve }) })
      const refused = { ok: false as const, error: softRefusal() }
      const props = {
        card, board: adminBoard, canEdit: true, onClose: vi.fn(), onOpenCard: vi.fn(),
        onForceMoveCard: which === 'move' ? vi.fn() : pending, onMoveCard: which === 'move' ? pending : vi.fn().mockResolvedValue(refused),
      }
      const { rerender } = render(<CardSummary {...props} />)
      await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
      pickOption(screen.getByLabelText(/, Column$/), 'Prospect')
      await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
      if (which === 'forced move') await userEvent.click(await screen.findByRole('button', { name: /^Move anyway/ }))
      rerender(<CardSummary {...props} card={{ ...card, version: 4, swimlane: 6 } as Card} />)
      // #3701: as the board does on a response. A dropped limit refusal is not the form's to report; any other
      // failure still shows inline, so it is.
      const limit: MoveBlockedError = { code: 'wip_limit_exceeded', column_name: 'Prospect', wip_limit: 2, current_count: 2 }
      expect(reportedByMoveForm(mark(limit))).toBe(false)
      expect(reportedByMoveForm(mark({ code: 'move_failed', detail: 'Nope.' }))).toBe(true)
      await act(async () => { answer(refused) })
      expect((filledAlerts()[0] ?? null)).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /^Move anyway/ })).not.toBeInTheDocument()
      expect(screen.getByTestId('card-summary-move-form')).toBeInTheDocument()
    })

    it('a change to the card that is not a move keeps the refusal', async () => {
      const props = { card, board: adminBoard, canEdit: true, onClose: vi.fn(), onOpenCard: vi.fn(), onForceMoveCard: vi.fn(), onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: softRefusal() }) }
      const { rerender } = render(<CardSummary {...props} />)
      await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
      pickOption(screen.getByLabelText(/, Column$/), 'Prospect')
      await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
      rerender(<CardSummary {...props} card={{ ...card, version: 4, title: 'Renamed' } as Card} />)
      expect(filledAlert()).toHaveTextContent('has reached its limit')
      expect(screen.getByRole('button', { name: /^Move anyway/ })).toBeInTheDocument()
    })

    it('collects a reason from an eligible assignee before forcing (#1923)', async () => {
      const onForceMoveCard = vi.fn().mockResolvedValue({ ok: true })
      const me = { id: 7, username: 'ada', display_name: 'Ada', avatar_url: '' }
      await refuse({
        board: { ...board, current_user_role: 'member', allow_assignee_override: true } as unknown as BoardFull,
        card: { ...card, assignee: me, assigned_by: 9 },
        currentUserId: 7,
        onForceMoveCard,
      })
      await userEvent.click(screen.getByRole('button', { name: 'Move anyway (assignee override)' }))
      // Cancel closes only the reason box.
      await userEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0])
      expect(screen.queryByLabelText('Reason (required)')).not.toBeInTheDocument()
      // A layout effect, so focus is there as soon as the click resolves (#2631).
      expect(screen.getByRole('button', { name: 'Move anyway (assignee override)' })).toHaveFocus()
      await userEvent.click(screen.getByRole('button', { name: 'Move anyway (assignee override)' }))
      await userEvent.type(screen.getByLabelText('Reason (required)'), 'Ship it')
      await userEvent.click(screen.getByRole('button', { name: 'Move anyway' }))
      expect(onForceMoveCard).toHaveBeenCalledWith(9, 1, 5, 9999, undefined, 'Ship it')
    })

    it('keeps the typed reason when the forced move fails, and drops the box when the target changes (#1923)', async () => {
      const onForceMoveCard = vi.fn().mockResolvedValue({ ok: false, error: new Error('nope') })
      const me = { id: 7, username: 'ada', display_name: 'Ada', avatar_url: '' }
      await refuse({
        board: { ...board, current_user_role: 'member', allow_assignee_override: true } as unknown as BoardFull,
        card: { ...card, assignee: me, assigned_by: 9 },
        currentUserId: 7,
        onForceMoveCard,
      })
      await userEvent.click(screen.getByRole('button', { name: 'Move anyway (assignee override)' }))
      // One Cancel and one submit while the box is open.
      expect(screen.queryByRole('button', { name: 'Move card' })).not.toBeInTheDocument()
      await userEvent.type(screen.getByLabelText('Reason (required)'), 'Ship it')
      await userEvent.click(screen.getByRole('button', { name: 'Move anyway' }))
      await waitFor(() => expect(onForceMoveCard).toHaveBeenCalled())
      expect(screen.getByLabelText('Reason (required)')).toHaveValue('Ship it')
      pickOption(screen.getByLabelText(/, Swimlane$/), screen.getByLabelText(/, Swimlane$/).textContent!)
      expect(screen.queryByLabelText('Reason (required)')).not.toBeInTheDocument()
    })

    it('tells another member who can override (#1923)', async () => {
      const bo = { id: 3, username: 'bo', display_name: 'Bo', avatar_url: '' }
      await refuse({
        board: { ...board, current_user_role: 'member', allow_assignee_override: true } as unknown as BoardFull,
        card: { ...card, assignee: bo, assigned_by: 9 },
        currentUserId: 7,
        onForceMoveCard: vi.fn(),
      })
      expect(screen.getByText("Ask Bo (the card's assignee) or a board admin to move it anyway.")).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Move anyway/ })).not.toBeInTheDocument()
    })

    it('keeps the form and error when the override itself fails', async () => {
      const onForceMoveCard = vi.fn().mockResolvedValue({ ok: false, error: new Error('nope') })
      await refuse({ onForceMoveCard })
      await userEvent.click(screen.getByRole('button', { name: /Move anyway/ }))
      expect(await screen.findByTestId('card-summary-move-form')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /Move anyway/ })).not.toBeInTheDocument()
    })

    it.each([
      ['fails with a non-limit error', () => vi.fn().mockResolvedValue({ ok: false, error: new Error('nope') })],
      ['throws', () => vi.fn().mockRejectedValue(new Error('boom'))],
    ])('hands focus to Move card when the forced move from the link %s (#2611)', async (_name, forced) => {
      await refuse({ onForceMoveCard: forced() })
      await userEvent.click(screen.getByRole('button', { name: /Move anyway/ }))
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: /Move anyway/ })).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Move card' })).toHaveFocus()
      })
    })

    it('offers nothing to a non-admin, for a hard limit, or without the prop', async () => {
      await refuse({ board: { ...board, current_user_role: 'member' } as unknown as BoardFull, onForceMoveCard: vi.fn() })
      expect(screen.queryByRole('button', { name: /Move anyway/ })).not.toBeInTheDocument()
    })

    it('gives a member with no override the soft next step (#3231)', async () => {
      await refuse({ board: { ...board, current_user_role: 'member' } as unknown as BoardFull, onForceMoveCard: vi.fn() })
      expect(screen.getByText('Move a card out of "Prospect" first, or ask a board admin to move it anyway.')).toBeInTheDocument()
    })

    it('gives a hard limit the hard next step (#3231)', async () => {
      const hard = axiosRefusal({ code: 'wip_hard_blocked', column_name: 'Prospect', wip_limit: 2, current_count: 2 })
      await refuse({ onForceMoveCard: vi.fn(), onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: hard }) })
      expect(screen.getByText('To unblock, move a card out of "Prospect", or raise the limit in Column settings.')).toBeInTheDocument()
    })

    it('never offers it for a hard limit', async () => {
      const hard = axiosRefusal({ code: 'wip_hard_blocked', column_name: 'Prospect', wip_limit: 2, current_count: 2 })
      await refuse({ onForceMoveCard: vi.fn(), onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: hard }) })
      expect(screen.queryByRole('button', { name: /Move anyway/ })).not.toBeInTheDocument()
    })

    it('offers nothing without onForceMoveCard', async () => {
      await refuse({})
      expect(screen.queryByRole('button', { name: /Move anyway/ })).not.toBeInTheDocument()
    })
  })
})

describe('CardSummary on a gated stage (#2278)', () => {
  const subs = [{ id: 21, uid: 's21', position: 0, name: 'Doing' }, { id: 22, uid: 's22', position: 1, name: 'Ready' }]
  const gatedBoard = {
    ...board,
    columns: board.columns.map((c) => (c.id === 2 ? { ...c, sub_columns: subs } : c)),
  } as unknown as BoardFull
  const gatedCard = { ...card, gates_passed: 0 } as unknown as Card

  it('offers every sub-column as a Move stop and sends the sub-column (G9)', async () => {
    const p = setup({ board: gatedBoard, card: gatedCard })
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    const select = screen.getByLabelText(/, Column$/)
    expect(optionTexts(select)).toEqual(['Prospect', 'Qualified: Doing', 'Qualified: Ready', 'Discovery'])
    expect(select).toHaveTextContent('Qualified: Doing')
    // Only the sub-column changes: that is a move, never a silent close.
    pickOption(select, 'Qualified: Ready')
    await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
    expect(p.onMoveCard).toHaveBeenCalledWith(9, 2, 5, 9999, 1)
  })

  it('offers an optional reason only for a move back a sub-column, and sends it trimmed (#1102)', async () => {
    const p = setup({ board: gatedBoard, card: { ...gatedCard, gates_passed: 1 } as unknown as Card })
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    const select = screen.getByLabelText(/, Column$/)
    expect(screen.queryByLabelText('Reason (optional)')).toBeNull()
    pickOption(select, 'Qualified: Doing')
    await userEvent.type(screen.getByLabelText('Reason (optional)'), ' Budget not confirmed ')
    // A place that reopens nothing hides the box and never sends what was typed.
    pickOption(select, 'Discovery')
    expect(screen.queryByLabelText('Reason (optional)')).toBeNull()
    pickOption(select, 'Qualified: Doing')
    // Another lane too: that is a movement, whose history entry could not show the reason.
    const lane = screen.getByLabelText(/, Swimlane$/)
    const own = lane.textContent!
    pickOption(lane, optionTexts(lane).find((t) => t !== own)!)
    expect(screen.queryByLabelText('Reason (optional)')).toBeNull()
    pickOption(lane, own)
    await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
    expect(p.onMoveCard).toHaveBeenCalledWith(9, 2, 5, 9999, 0, 'Budget not confirmed')
  })

  it('moves back with no reason in one press (#1102)', async () => {
    const p = setup({ board: gatedBoard, card: { ...gatedCard, gates_passed: 1 } as unknown as Card })
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    pickOption(screen.getByLabelText(/, Column$/), 'Qualified: Doing')
    await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
    expect(p.onMoveCard).toHaveBeenCalledWith(9, 2, 5, 9999, 0)
  })

  it('marks the current sub-column with aria-current only, in a list (G7)', () => {
    setup({ board: gatedBoard, card: gatedCard })
    const list = screen.getByTestId('card-summary-sub-columns')
    expect(list.tagName).toBe('OL')
    const items = within(list).getAllByRole('listitem')
    expect(items[0]).toHaveAttribute('aria-current', 'step')
    expect(items[0]).toHaveClass('bg-primary-emphasis/15')
    expect(items[1]).not.toHaveAttribute('aria-current')
    expect(list).not.toHaveTextContent('(current)')
  })

})

// #2391 (owner decision): labels have a visible carrier at Dense, beside the due date.
describe('CardSummary — labels row', () => {
  it('lists the card\'s labels by name', () => {
    setup({ card: { ...card, labels: [{ id: 1, uid: 'l1', name: 'Renewal', color: '#10B981' }, { id: 2, uid: 'l2', name: 'Expansion', color: '#8B5CF6' }] } as Card })
    const list = screen.getByTestId('card-summary-sheet-labels')
    expect(within(list).getAllByRole('listitem').map((i) => i.textContent)).toEqual(['Renewal', 'Expansion'])
  })

  it('says None when the card has no labels', () => {
    setup({ card: { ...card, labels: [] } as Card })
    expect(screen.getByText('Labels').nextElementSibling).toHaveTextContent('None')
  })
})

describe('CardSummary — a card payload without labels (#2391)', () => {
  it('still opens and says None', () => {
    const { labels: _omit, ...noLabels } = { ...card, labels: [] } as Card
    setup({ card: noLabels as Card })
    expect(screen.getByTestId('card-summary')).toBeInTheDocument()
    expect(screen.getByText('Labels').nextElementSibling).toHaveTextContent('None')
  })
})

describe('CardSummary track hint (#2542)', () => {
  const trackBoard = {
    ...board,
    columns: board.columns.map((c) => (c.id === 2 ? { ...c, tracks: [{ id: 1, field_id: 1, field_uid: 'f1', name: 'Deal value', position: 0 }] } : c)),
  } as unknown as BoardFull

  it('says where to change a check, as static text with no focusable element', () => {
    setup({ board: trackBoard, currentUserId: 7, card: { ...card, created_by: { id: 7 } } as unknown as Card })
    const hint = screen.getByTestId('summary-track-hint')
    expect(hint).toHaveTextContent("Change these from their chips on the card, or under \"To finish\" in the card's details.")
    expect(hint.querySelector('a, button, input, [tabindex]')).toBeNull()
  })

  it('omits the line for someone who cannot change a check (#3491)', () => {
    setup({ board: trackBoard, currentUserId: 8, card: { ...card, created_by: { id: 7 } } as unknown as Card })
    expect(screen.queryByTestId('summary-track-hint')).not.toBeInTheDocument()
  })

  it('omits the line when the swimlane sets them all, so none can be changed here (#2974)', () => {
    const laneSets = { ...trackBoard, swimlanes: board.swimlanes.map((s) => ({ ...s, not_applicable_field_ids: [1] })) } as unknown as BoardFull
    setup({ board: laneSets, currentUserId: 7, card: { ...card, created_by: { id: 7 } } as unknown as Card })
    expect(screen.getByRole('list', { name: /^To finish in / })).toHaveTextContent('Not applicable for this swimlane')
    expect(screen.queryByTestId('summary-track-hint')).not.toBeInTheDocument()
  })

  it('omits the line when the card has no tracks', () => {
    setup()
    expect(screen.queryByTestId('summary-track-hint')).not.toBeInTheDocument()
  })
})

describe('CardSummary — forced move focus (#2608)', () => {
  it('focuses Move in the same update that closes the form', async () => {
    let answer!: (r: { ok: true }) => void
    const refusal = new AxiosError('conflict', 'ERR_BAD_REQUEST', undefined, undefined, { status: 409, data: { code: 'wip_limit_exceeded', column_name: 'Prospect', wip_limit: 2, current_count: 2 } } as never)
    setup({
      board: { ...board, current_user_role: 'admin' } as unknown as BoardFull,
      onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: refusal }),
      onForceMoveCard: vi.fn().mockReturnValue(new Promise((resolve) => { answer = resolve })),
    })
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    pickOption(screen.getByLabelText(/, Column$/), 'Prospect')
    await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
    await userEvent.click(await screen.findByRole('button', { name: /Move anyway/ }))
    answer({ ok: true })
    let focused: Element | null = null
    await waitFor(() => {
      expect(screen.queryByTestId('card-summary-move-form')).toBeNull()
      focused = document.activeElement
    })
    expect(focused).toBe(screen.getByRole('button', { name: /^Move to/ }))
  })
})

describe('CardSummary — hard refusal focus (#2608)', () => {
  it('focuses Move card in the same update that drops the reason form', async () => {
    const conflict = (code: string) => new AxiosError('conflict', 'ERR_BAD_REQUEST', undefined, undefined, { status: 409, data: { code, column_name: 'Prospect', wip_limit: 2, current_count: 2 } } as never)
    let answer!: (r: { ok: false; error: unknown }) => void
    const me = { id: 7, username: 'ada', display_name: 'Ada', avatar_url: '' }
    setup({
      board: { ...board, current_user_role: 'member', allow_assignee_override: true } as unknown as BoardFull,
      card: { ...card, assignee: me, assigned_by: 9 } as Card,
      currentUserId: 7,
      onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: conflict('wip_limit_exceeded') }),
      onForceMoveCard: vi.fn().mockReturnValue(new Promise((resolve) => { answer = resolve })),
    })
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    pickOption(screen.getByLabelText(/, Column$/), 'Prospect')
    await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Move anyway (assignee override)' }))
    await userEvent.type(screen.getByLabelText('Reason (required)'), 'Ship it')
    await userEvent.click(screen.getByRole('button', { name: 'Move anyway' }))
    answer({ ok: false, error: conflict('wip_hard_blocked') })
    let focused: Element | null = null
    await waitFor(() => {
      expect(screen.queryByLabelText('Reason (required)')).toBeNull()
      focused = document.activeElement
    })
    expect(focused).toBe(screen.getByRole('button', { name: 'Move card' }))
  })
})

describe('CardSummary shortcut scope (#2767)', () => {
  it('scopes the peek root so board single-key shortcuts skip it', () => {
    setup()
    expect(screen.getByTestId('card-summary').closest('[data-shortcut-scope="card-sheet"]')).not.toBeNull()
  })

  // Without the root's DOM attribute only the capture handler can identify the key, which is
  // the position of any layer the peek portals to <body>.
  it('marks a key that the DOM attribute cannot see, as from a portaled layer (#2710)', () => {
    setup()
    const sheet = screen.getByTestId('card-summary')
    sheet.closest('[data-shortcut-scope="card-sheet"]')!.removeAttribute('data-shortcut-scope')
    let marked = false
    const listener = (e: KeyboardEvent) => { marked = isCardSheetKey(e) }
    document.addEventListener('keydown', listener)
    fireEvent.keyDown(sheet, { key: 'e' })
    document.removeEventListener('keydown', listener)
    expect(marked).toBe(true)
  })
})

describe('CardSummary — card section switches (#2891)', () => {
  beforeEach(() => {
  })

  const overdueCard = { ...card, due_date: '2020-01-15', is_stale: false } as Card

  it('shows the Due date row and the dated banner while Due date is on (absent map reads as on)', () => {
    setup({ card: overdueCard })
    expect(screen.getByText('Due date')).toBeInTheDocument()
    expect(screen.getByText(/^Was due /)).toBeInTheDocument()
  })

  it('hides the Due date row and keeps an undated Overdue banner while Due date is off', () => {
    setup({ card: overdueCard, board: { ...board, card_sections: { due_date: false } } as unknown as BoardFull })
    expect(screen.queryByText('Due date')).toBeNull()
    expect(screen.queryByText(/^Was due /)).toBeNull()
    expect(screen.getByText('Overdue')).toBeInTheDocument()
  })
})

// #2892: pinned fields edit in place in the editable summary.
describe('CardSummary — editable pinned fields', () => {
  const editBoard = {
    ...board,
    current_user_role: 'admin',
    custom_field_definitions: [
      { id: 11, name: 'Stage', field_type: 'dropdown', choices: ['A', 'B'], position: 0, show_on_card: true },
      { id: 12, name: 'Signed', field_type: 'checkbox', choices: [], position: 1, show_on_card: true },
      { id: 13, name: 'Hidden', field_type: 'dropdown', choices: ['X'], position: 2, show_on_card: false },
    ],
  } as unknown as BoardFull
  const editCard = { ...card, custom_field_values: [{ field_definition: 11, value: 'A' }] } as unknown as Card
  beforeEach(() => { updateCard.mockReset() })

  it('picks a dropdown value in place and hands the updated card back', async () => {
    const updated = { ...editCard, version: 4 }
    updateCard.mockResolvedValue(updated)
    const onCardUpdated = vi.fn()
    setup({ board: editBoard, card: editCard, onCardUpdated })
    await userEvent.click(screen.getByTestId('summary-edit-11'))
    await userEvent.click(await screen.findByRole('option', { name: 'B' }))
    await waitFor(() => expect(onCardUpdated).toHaveBeenCalledWith(updated))
    expect(updateCard).toHaveBeenCalledWith(1, 9, { custom_field_values: [{ field_definition: 11, value: 'B' }] })
  })

  it('toggles a checkbox field in place', async () => {
    updateCard.mockResolvedValue(editCard)
    setup({ board: editBoard, card: editCard, onCardUpdated: vi.fn() })
    await userEvent.click(screen.getByTestId('summary-edit-12'))
    expect(updateCard).toHaveBeenCalledWith(1, 9, { custom_field_values: [{ field_definition: 12, value: 'true' }] })
  })

  it('shows a save failure instead of swallowing it', async () => {
    updateCard.mockRejectedValue(new Error('boom'))
    setup({ board: editBoard, card: editCard, onCardUpdated: vi.fn() })
    await userEvent.click(screen.getByTestId('summary-edit-12'))
    await waitFor(() => expect(filledAlert()).toHaveTextContent(/Could not save/))
  })

  it.each([
    ['member', /^Class limit reached: .*first, or ask a board admin to raise the limit\.$/],
    ['admin', /^Class limit reached: .*first, or raise the limit in Column settings\.$/],
    ['site_admin', /^Class limit reached: .*first, or raise the limit in Column settings\.$/],
  ])('words a class limit refusal for a %s (#1103)', async (role, message) => {
    updateCard.mockRejectedValue(Object.assign(new Error('409'), {
      isAxiosError: true,
      response: { status: 409, data: { code: 'class_wip_limit_exceeded', column_name: 'Proposal', class_name: 'Expedite', current_count: 1, wip_limit: 1 } },
    }))
    setup({
      board: { ...editBoard, current_user_role: role } as unknown as BoardFull,
      // A member may edit a card they created.
      card: { ...editCard, created_by: { id: 3 } } as unknown as Card, currentUserId: 3, onCardUpdated: vi.fn(),
    })
    await userEvent.click(screen.getByTestId('summary-edit-11'))
    await userEvent.click(await screen.findByRole('option', { name: 'B' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent(message))
  })

  it('offers no in-place edit to a viewer or on an unpinned field', () => {
    setup({ board: editBoard, card: editCard, canEdit: false })
    expect(screen.queryByTestId('summary-edit-11')).toBeNull()
  })

  it('is non-modal and offers Move to…', () => {
    setup({ board: editBoard, card: editCard })
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'false')
    expect(screen.queryByTestId('summary-edit-13')).toBeNull()
    expect(screen.getByRole('button', { name: /^Move to/ })).toBeInTheDocument()
  })
})

// #2921: every field type edits in place, a changed card is not overwritten silently, and Escape stops at the editor.
describe('CardSummary — popover editor for every field type (#2921)', () => {
  const fieldBoard = {
    ...board,
    current_user_role: 'admin',
    custom_field_definitions: [
      { id: 21, name: 'Notes', field_type: 'text', choices: [], position: 0, show_on_card: true },
      { id: 22, name: 'Points', field_type: 'number', choices: [], position: 1, show_on_card: true },
      { id: 23, name: 'Ship date', field_type: 'date', choices: [], position: 2, show_on_card: true },
      { id: 24, name: 'Spec', field_type: 'url', choices: [], position: 3, show_on_card: true },
      { id: 25, name: 'Platforms', field_type: 'multi_select', choices: ['web', 'ios', 'android'], position: 4, show_on_card: true },
    ],
  } as unknown as BoardFull
  const fieldCard = { ...card, custom_field_values: [{ field_definition: 21, value: 'old' }, { field_definition: 25, value: '["web"]' }] } as unknown as Card
  beforeEach(() => { updateCard.mockReset() })

  it('edits a text field through the shared input and saves with Save', async () => {
    updateCard.mockResolvedValue({ ...fieldCard, version: 4 })
    const onCardUpdated = vi.fn()
    setup({ board: fieldBoard, card: fieldCard, onCardUpdated })
    await userEvent.click(screen.getByTestId('summary-edit-21'))
    const input = await screen.findByDisplayValue('old')
    await userEvent.clear(input)
    await userEvent.type(input, 'new text')
    expect(updateCard).not.toHaveBeenCalled()
    await userEvent.click(screen.getByTestId('quick-edit-save'))
    await waitFor(() => expect(onCardUpdated).toHaveBeenCalled())
    expect(updateCard).toHaveBeenCalledWith(1, 9, { custom_field_values: [{ field_definition: 21, value: 'new text' }] })
    expect(screen.queryByTestId('custom-field-quick-edit-popover')).toBeNull()
  })

  it.each([[22, 'textbox', '7'], [23, null, '2026-12-31']])('opens an editor for field %i with no value yet', async (id, role, typed) => {
    updateCard.mockResolvedValue(fieldCard)
    setup({ board: fieldBoard, card: fieldCard, onCardUpdated: vi.fn() })
    await userEvent.click(screen.getByTestId(`summary-edit-${id}`))
    const pop = await screen.findByTestId('custom-field-quick-edit-popover')
    const input = (role ? within(pop).getByRole(role) : pop.querySelector('input[type="date"]')) as HTMLInputElement
    // Focused first, as picking or typing a date does: a date is handed over on leaving the field (#3363),
    // which the click on Save does.
    input.focus()
    fireEvent.change(input, { target: { value: typed } })
    await userEvent.click(screen.getByTestId('quick-edit-save'))
    await waitFor(() => expect(updateCard).toHaveBeenCalledWith(1, 9, { custom_field_values: [{ field_definition: id, value: typed }] }))
  })

  // docs/features/cards.md and the changelog say multi-select fields edit in the summary too: pick values, then Save.
  it('edits a multi-select field: picks values in its menu, holds them as the draft, and saves with Save', async () => {
    updateCard.mockResolvedValue({ ...fieldCard, version: 4 })
    const onCardUpdated = vi.fn()
    setup({ board: fieldBoard, card: fieldCard, onCardUpdated })
    await userEvent.click(screen.getByTestId('summary-edit-25'))
    const pop = await screen.findByTestId('custom-field-quick-edit-popover')
    fireEvent.click(within(pop).getByRole('button', { name: 'web, Platforms' }))
    fireEvent.mouseDown(screen.getByRole('option', { name: 'android' }))
    fireEvent.mouseDown(screen.getByRole('option', { name: 'ios' }))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(updateCard).not.toHaveBeenCalled()
    expect(within(pop).getByRole('button', { name: 'web, ios, android, Platforms' })).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('quick-edit-save'))
    await waitFor(() => expect(onCardUpdated).toHaveBeenCalled())
    expect(updateCard).toHaveBeenCalledWith(1, 9, { custom_field_values: [{ field_definition: 25, value: '["web","ios","android"]' }] })
    expect(screen.queryByTestId('custom-field-quick-edit-popover')).toBeNull()
  })

  it('keeps the open editor and its draft on a second press of the same pill (#3630)', async () => {
    setup({ board: fieldBoard, card: fieldCard, onCardUpdated: vi.fn() })
    await userEvent.click(screen.getByTestId('summary-edit-21'))
    const input = await screen.findByDisplayValue('old')
    await userEvent.clear(input)
    await userEvent.type(input, 'draft')
    fireEvent.click(screen.getByTestId('summary-edit-21'))
    expect(screen.getByDisplayValue('draft')).toBe(input)
    expect(updateCard).not.toHaveBeenCalled()
  })

  it('returns focus from the editor when an outside scroll closes it, and leaves focus elsewhere alone (#3630)', async () => {
    setup({ board: fieldBoard, card: fieldCard, onCardUpdated: vi.fn() })
    const other = document.body.appendChild(document.createElement('input'))
    try {
      const pill = () => screen.getByTestId('summary-edit-21')
      await userEvent.click(pill())
      ;(await screen.findByDisplayValue('old')).focus()
      const focus = vi.spyOn(HTMLElement.prototype, 'focus')
      fireEvent.scroll(document)
      expect(screen.queryByTestId('custom-field-quick-edit-popover')).toBeNull()
      expect(pill()).toHaveFocus()
      // Never a call that could move the page back to the pill.
      expect(focus.mock.calls.every(([o]) => o?.preventScroll)).toBe(true)
      focus.mockRestore()

      await userEvent.click(pill())
      await screen.findByDisplayValue('old')
      other.focus()
      fireEvent.scroll(document)
      expect(screen.queryByTestId('custom-field-quick-edit-popover')).toBeNull()
      expect(other).toHaveFocus()
    } finally { other.remove() }
  })

  it('refuses to save an invalid URL (Save is inert) and keeps the editor open', async () => {
    setup({ board: fieldBoard, card: fieldCard, onCardUpdated: vi.fn() })
    await userEvent.click(screen.getByTestId('summary-edit-24'))
    const pop = await screen.findByTestId('custom-field-quick-edit-popover')
    await userEvent.type(within(pop).getByRole('textbox'), 'not a url{Enter}')
    await userEvent.click(screen.getByTestId('quick-edit-save'))
    expect(updateCard).not.toHaveBeenCalled()
    expect(screen.getByTestId('custom-field-quick-edit-popover')).toBeInTheDocument()
  })

  const mounted = () => {
    const props = { card: fieldCard, board: fieldBoard, canEdit: true, onClose: vi.fn(), onOpenCard: vi.fn(), onMoveCard: vi.fn(), onCardUpdated: vi.fn() }
    const view = render(<CardSummary {...props} />)
    return { props, view }
  }

  it('keeps the typed value and says so when the field changed under the open editor, then saves on a second Save', async () => {
    updateCard.mockResolvedValue(fieldCard)
    const { props, view } = mounted()
    await userEvent.click(screen.getByTestId('summary-edit-21'))
    const input = await screen.findByDisplayValue('old')
    await userEvent.clear(input)
    await userEvent.type(input, 'mine')
    const live = { ...fieldCard, version: 5, custom_field_values: [{ field_definition: 21, value: 'theirs' }] } as unknown as Card
    view.rerender(<CardSummary {...props} card={live} />)
    expect(screen.getByDisplayValue('mine')).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('quick-edit-save'))
    expect(updateCard).not.toHaveBeenCalled()
    expect(screen.getByTestId('quick-edit-notice')).toHaveTextContent('Notes changed while you were editing; it is now "theirs". Your entry is kept.')
    // One channel: the popover's role="alert" notice speaks it; there is no second live region repeating it.
    expect(screen.queryByTestId('card-summary-edit-status')).toBeNull()
    expect(filledAlerts()).toHaveLength(1)
    expect(screen.getByDisplayValue('mine')).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('quick-edit-save'))
    await waitFor(() => expect(updateCard).toHaveBeenCalledWith(1, 9, { custom_field_values: [{ field_definition: 21, value: 'mine' }] }))
  })

  // #3508: picks are merged choice by choice, so there is nothing to replace and no second Save.
  it("keeps a choice a teammate added to a multi-select under the open editor, on the first Save", async () => {
    updateCard.mockResolvedValue(fieldCard)
    const { props, view } = mounted()
    await userEvent.click(screen.getByTestId('summary-edit-25'))
    const pop = await screen.findByTestId('custom-field-quick-edit-popover')
    fireEvent.click(within(pop).getByRole('button', { name: 'web, Platforms' }))
    fireEvent.mouseDown(screen.getByRole('option', { name: 'ios' }))
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    const live = { ...fieldCard, version: 5, custom_field_values: [{ field_definition: 25, value: '["web","android"]' }] } as unknown as Card
    view.rerender(<CardSummary {...props} card={live} />)
    await userEvent.click(screen.getByTestId('quick-edit-save'))
    await waitFor(() => expect(updateCard).toHaveBeenCalledWith(1, 9, { custom_field_values: [{ field_definition: 25, value: '["web","ios","android"]' }] }))
    expect(screen.queryByTestId('quick-edit-notice')).toBeNull()
  })

  it('saves normally when only another field changed (version bump, same value)', async () => {
    updateCard.mockResolvedValue(fieldCard)
    const { props, view } = mounted()
    await userEvent.click(screen.getByTestId('summary-edit-21'))
    await userEvent.type(await screen.findByDisplayValue('old'), '!')
    view.rerender(<CardSummary {...props} card={{ ...fieldCard, version: 5 } as unknown as Card} />)
    await userEvent.click(screen.getByTestId('quick-edit-save'))
    await waitFor(() => expect(updateCard).toHaveBeenCalled())
    expect(screen.queryByTestId('quick-edit-notice')).toBeNull()
  })

  // #3508: the answer can come after the editor, or the whole preview, has closed.
  describe('a save that fails after its editor closed (#3508)', () => {
    let refuse: () => void
    const saving = async () => {
      updateCard.mockImplementation(() => new Promise((_, reject) => { refuse = () => reject(new Error('boom')) }))
      const props = { card: fieldCard, board: fieldBoard, canEdit: true, onClose: vi.fn(), onOpenCard: vi.fn(), onMoveCard: vi.fn(), onCardUpdated: vi.fn() }
      const view = render(<ToastProvider><CardSummary {...props} /></ToastProvider>)
      await userEvent.click(screen.getByTestId('summary-edit-21'))
      await userEvent.type(await screen.findByDisplayValue('old'), '!')
      await userEvent.click(screen.getByTestId('quick-edit-save'))
      return view
    }

    it('says so in the preview, and leaves another field opened meanwhile alone', async () => {
      await saving()
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      await userEvent.click(screen.getByTestId('summary-edit-22'))
      await act(async () => { refuse() })
      expect(screen.getByText('Could not save: a network error occurred.')).toBeInTheDocument()
      expect(screen.queryByTestId('quick-edit-notice')).toBeNull()
      expect(screen.getByRole('group', { name: 'Edit Points' })).toBeInTheDocument()
    })

    it('says so in a toast once the preview is gone', async () => {
      const view = await saving()
      view.rerender(<ToastProvider><div /></ToastProvider>)
      await act(async () => { refuse() })
      expect(screen.getByText(`Notes not saved on “${fieldCard.title}”`)).toBeInTheDocument()
    })
  })

  it('keeps the editor and the typed value when the save fails', async () => {
    updateCard.mockRejectedValue(new Error('boom'))
    mounted()
    await userEvent.click(screen.getByTestId('summary-edit-21'))
    await userEvent.type(await screen.findByDisplayValue('old'), '!')
    await userEvent.click(screen.getByTestId('quick-edit-save'))
    expect(await screen.findByTestId('quick-edit-notice')).toHaveTextContent('Your entry is kept')
    expect(screen.getByDisplayValue('old!')).toBeInTheDocument()
    // The popover's alert is the only one: the summary's own "Could not save: ..." alert stays silent.
    expect(filledAlerts()).toHaveLength(1)
  })

  it.each([
    ['Save', async () => { await userEvent.click(screen.getByTestId('quick-edit-save')) }],
    ['Escape', async () => { await userEvent.keyboard('{Escape}{Escape}') }],
  ])('returns focus to the field trigger when the editor closes by %s', async (_name, close) => {
    updateCard.mockResolvedValue(fieldCard)
    mounted()
    const trigger = screen.getByTestId('summary-edit-21')
    await userEvent.click(trigger)
    await screen.findByDisplayValue('old')
    await close()
    await waitFor(() => expect(screen.queryByTestId('custom-field-quick-edit-popover')).toBeNull())
    await waitFor(() => expect(screen.getByTestId('summary-edit-21')).toHaveFocus())
  })

  it('Escape closes only the editor: the summary stays, the next Escape closes the summary', async () => {
    const { props } = mounted()
    await userEvent.click(screen.getByTestId('summary-edit-21'))
    const input = await screen.findByDisplayValue('old')
    expect(input).toHaveFocus()
    // Escape ordering: the first is handled by the focused input (priority 33), which only reverts its edit.
    await userEvent.keyboard('{Escape}')
    expect(screen.getByTestId('custom-field-quick-edit-popover')).toBeInTheDocument()
    expect(props.onClose).not.toHaveBeenCalled()
    // The second reaches the summary's stack entry (32), which closes only the popover.
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByTestId('custom-field-quick-edit-popover')).toBeNull()
    expect(props.onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(props.onClose).toHaveBeenCalledTimes(1)
  })

  it('does not open an editor for a viewer', () => {
    setup({ board: fieldBoard, card: fieldCard, canEdit: false })
    expect(screen.queryByTestId('summary-edit-21')).toBeNull()
    expect(screen.queryByTestId('custom-field-quick-edit-popover')).toBeNull()
  })
})

describe('CardSummary — focus and names (#2892)', () => {
  it('does not take focus back from a control the user focused elsewhere on close', () => {
    const input = document.createElement('input')
    document.body.appendChild(input)
    const { unmount } = render(<CardSummary {...{ card, board, canEdit: true, onClose: vi.fn(), onOpenCard: vi.fn(), onMoveCard: vi.fn() }} />)
    input.focus()
    unmount()
    expect(document.activeElement).toBe(input)
    input.remove()
  })
})

// #3089: a member's peek on a colleague's card offers no field edit and no "Fill in".
describe("CardSummary — a colleague's card", () => {
  const owned = { ...card, created_by: { id: 1, username: 'u', display_name: 'U', avatar_url: '' } } as unknown as Card
  const memberBoard = {
    ...board,
    current_user_role: 'member',
    custom_field_definitions: [{ id: 11, name: 'Stage', field_type: 'dropdown', choices: ['A'], position: 0, show_on_card: true }],
  } as unknown as BoardFull

  it('shows pinned values as text for a colleague, and as buttons for the creator', () => {
    setup({ board: memberBoard, card: owned, currentUserId: 99 })
    expect(screen.queryByTestId('summary-edit-11')).toBeNull()
    cleanup()
    setup({ board: memberBoard, card: owned, currentUserId: 1 })
    expect(screen.getByTestId('summary-edit-11')).toBeInTheDocument()
  })

  it('offers no "Fill in" on an entry refusal', async () => {
    const error = { response: { status: 409, data: { code: 'entry_requirements_unmet', detail: 'x', column_name: 'Proposal', mode: 'block', unmet: [], also: [] } } }
    setup({ board: memberBoard, card: owned, currentUserId: 99, onMoveCard: vi.fn().mockResolvedValue({ ok: false, error }) })
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    pickOption(screen.getByLabelText(/, Column$/), 'Prospect')
    await userEvent.click(screen.getByRole('button', { name: 'Move card' }))
    await findFilledAlert()
    expect(screen.queryByRole('button', { name: 'Fill in' })).toBeNull()
  })
})

// #3471: a Move pick whose column, sub-column or swimlane is removed while the form is open.
describe('CardSummary stale Move pick (#3471)', () => {
  const gated = { id: 3, name: 'Discovery', position: 2, sub_columns: [
    { id: 31, position: 0, name: 'Doing' }, { id: 32, position: 1, name: 'Ready' }, { id: 33, position: 2, name: 'Review' },
  ], tracks: [] }
  const withGate = { ...board, columns: [...board.columns.slice(0, 2), gated] } as unknown as BoardFull

  async function open(over: Partial<Parameters<typeof CardSummary>[0]> = {}, b: BoardFull = board) {
    const props = { card, board: b, canEdit: true, onClose: vi.fn(), onOpenCard: vi.fn(), onMoveCard: vi.fn().mockResolvedValue({ ok: true }), ...over }
    const view = render(<CardSummary {...props} />)
    await userEvent.click(screen.getByRole('button', { name: /^Move to/ }))
    const swap = (next: BoardFull, c = card) => view.rerender(<CardSummary {...props} card={c} board={next} />)
    return { props, swap }
  }
  const column = () => screen.getByLabelText(/, Column$/)
  const lane = () => screen.getByLabelText(/, Swimlane$/)
  const submit = () => userEvent.click(screen.getByRole('button', { name: 'Move card' }))

  it('falls back to the current column when the picked one is removed, and moves nothing', async () => {
    const { props, swap } = await open()
    pickOption(column(), 'Prospect')
    swap({ ...board, columns: board.columns.slice(1) } as unknown as BoardFull)
    expect(column()).toHaveTextContent('Qualified')
    await submit()
    expect(props.onMoveCard).not.toHaveBeenCalled()
  })

  it('falls back to the current swimlane when the picked one is removed', async () => {
    const { props, swap } = await open()
    pickOption(lane(), 'APAC')
    swap({ ...board, swimlanes: [board.swimlanes[0]] } as unknown as BoardFull)
    expect(lane()).toHaveTextContent('North America')
    await submit()
    expect(props.onMoveCard).not.toHaveBeenCalled()
  })

  // The fallback is "not picked", not a pick of the place the card had then (#3480).
  it('moves nothing when a teammate moves the card after the picked column was removed', async () => {
    const { props, swap } = await open()
    pickOption(column(), 'Discovery')
    const gone = { ...board, columns: board.columns.slice(0, 2) } as unknown as BoardFull
    swap(gone)
    swap(gone, { ...card, version: 4, column: 1 } as Card)
    expect(column()).toHaveTextContent('Prospect')
    await submit()
    expect(props.onMoveCard).not.toHaveBeenCalled()
    expect(screen.queryByTestId('card-summary-move-form')).not.toBeInTheDocument()
  })

  it('moves nothing when a teammate moves the card after the picked swimlane was removed', async () => {
    const emea = { ...board.swimlanes[0], id: 7, name: 'EMEA' }
    const { props, swap } = await open({}, { ...board, swimlanes: [...board.swimlanes, emea] } as unknown as BoardFull)
    pickOption(lane(), 'EMEA')
    swap(board)
    swap(board, { ...card, version: 4, swimlane: 6 } as Card)
    expect(lane()).toHaveTextContent('APAC')
    await submit()
    expect(props.onMoveCard).not.toHaveBeenCalled()
    expect(screen.queryByTestId('card-summary-move-form')).not.toBeInTheDocument()
  })

  it.each([[31, 'an earlier sub-column'], [32, 'the picked sub-column']])('never retargets when %s (%s) is removed', async (gone) => {
    const { props, swap } = await open({}, withGate)
    pickOption(column(), 'Discovery: Ready')
    swap({ ...withGate, columns: [...board.columns.slice(0, 2), { ...gated, sub_columns: gated.sub_columns.filter((s) => s.id !== gone) }] } as unknown as BoardFull)
    expect(column()).toHaveTextContent(gone === 31 ? 'Discovery: Ready' : 'Qualified')
    await submit()
    if (gone === 31) expect(props.onMoveCard).toHaveBeenCalledWith(9, 3, 5, 9999, 0)
    else expect(props.onMoveCard).not.toHaveBeenCalled()
  })

  it('drops the refusal and its override with the removed target', async () => {
    const refused = new AxiosError('conflict', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 409, data: { code: 'wip_limit_exceeded', column_name: 'Prospect', wip_limit: 2, current_count: 2 },
    } as never)
    const onForceMoveCard = vi.fn()
    const { swap } = await open(
      { onForceMoveCard, onMoveCard: vi.fn().mockResolvedValue({ ok: false, error: refused }) },
      { ...board, current_user_role: 'admin' } as unknown as BoardFull,
    )
    pickOption(column(), 'Prospect')
    await submit()
    await findFilledAlert()
    act(() => screen.getByRole('button', { name: /anyway/i }).focus())
    swap({ ...board, current_user_role: 'admin', columns: board.columns.slice(1) } as unknown as BoardFull)
    expect(document.activeElement).toBe(column())
    expect(screen.queryByRole('button', { name: /anyway/i })).toBeNull()
    expect((filledAlerts()[0] ?? null)).toBeNull()
  })
})

describe('CardSummary checks (#2974)', () => {
  const checkBoard = {
    ...board,
    columns: board.columns.map((c) => (c.id === 2 ? { ...c, tracks: [{ id: 1, field_id: 1, field_uid: 'f1', name: 'Deal value', position: 0 }] } : c)),
  } as unknown as BoardFull

  it('names the list after the column and tells Not set from Open', () => {
    setup({ board: checkBoard, card: { ...card, custom_field_values: [] } as Card })
    const name = checkBoard.columns.find((c) => c.id === 2)!.name
    expect(screen.getByRole('list', { name: `To finish in ${name}` })).toHaveTextContent('Deal valueNot set')
  })
})
