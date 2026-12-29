import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api/flowMetrics', () => ({ getFlowAttention: vi.fn() }))

import { getFlowAttention } from '../api/flowMetrics'
import AttentionStrip from '../components/Board/AttentionStrip'
import { resetAttentionQueueCache } from '../hooks/useAttentionQueue'
import { useAttentionStripPref } from '../hooks/useAttentionStripPref'
import type { Card, Column, FlowAttention, FlowAttentionItem, Swimlane } from '../types'

const get = vi.mocked(getFlowAttention)
const columns = [{ id: 1, uid: 'c1', name: 'Review', is_done: false }, { id: 2, uid: 'c2', name: 'Done', is_done: true }] as Column[]
const swimlanes = [{ id: 1, name: 'Mobile' }] as Swimlane[]
const card = (id: number, over: Partial<Card> = {}) =>
  ({ id, uid: `u${id}`, title: `Card ${id}`, column: 1, swimlane: 1, assignee: null, blocked_at: null, blocked_reason: null, blocker_count: 0, archived_at: null, ...over }) as Card
const item = (id: number, over: Partial<FlowAttentionItem> = {}): FlowAttentionItem => ({
  card_uid: `u${id}`, column_uid: 'c1', swimlane_id: 1, age_days: 21, unmoved_days: 5, column_age_days: 5, stale_threshold_days: 14, reasons: ['past_p85'], block_reason: null, ...over,
})
const payload = (items: FlowAttentionItem[], over: Partial<FlowAttention> = {}): FlowAttention => ({
  definition: 'd', stalled_threshold_days: 7, cycle_time_percentiles: { p50: 4, p85: 8.4, p95: null }, items, items_total: items.length,
  cards: items.map((i) => ({ uid: i.card_uid, id: Number(i.card_uid.slice(1)), title: `Card ${i.card_uid.slice(1)}`, archived: false, assignee: null, swimlane: { id: 1, name: 'Mobile' } })), ...over,
})
const CARDS = [1, 2, 3, 4, 5].map((n) => card(n))
const refusal = (status: number, code: string) => ({ response: { status, data: { code }, headers: {} } })

function setup(over: Partial<Omit<React.ComponentProps<typeof AttentionStrip>, 'onOpenCard' | 'onOpenAnalytics'>> = {}) {
  const onOpenCard = vi.fn()
  const onOpenAnalytics = vi.fn()
  const props = { boardId: 1, userId: 5, phone: false, cards: CARDS, columns, swimlanes, onOpenCard, onOpenAnalytics, ...over }
  const view = render(<AttentionStrip {...props} />)
  return { onOpenCard, onOpenAnalytics, update: (next: Partial<typeof props>) => view.rerender(<AttentionStrip {...props} {...next} />) }
}
const strip = () => screen.getByRole('group', { name: 'Needs attention' })
const items = () => screen.getAllByTestId('attention-item')
const all = () => screen.getByTestId('attention-all')
const live = () => screen.getByTestId('attention-status')

describe('AttentionStrip (#1358)', () => {
  beforeEach(() => {
    resetAttentionQueueCache()
    get.mockReset()
    get.mockResolvedValue(payload([item(3), item(1, { reasons: ['blocked', 'stalled'] }), item(2), item(4)]))
  })

  it("shows the first three cards in the server's order, the total and why", async () => {
    setup({ cards: [card(1, { blocked_at: new Date(Date.now() - 3 * 86_400_000 - 1000).toISOString(), blocked_reason: 'waiting on legal' }), ...CARDS.slice(1)] })
    expect(strip()).toHaveTextContent('Checking cards…')
    await screen.findAllByTestId('attention-item')
    expect(items().map((el) => el.textContent)).toEqual([
      'Card 3 In progress 21 days, longer than most finished cards',
      'Card 1 Blocked 3d: waiting on legal +1 more reason',
      'Card 2 In progress 21 days, longer than most finished cards',
    ])
    expect(items()[1]).toHaveAttribute('title', 'Card 1\nBlocked 3d: waiting on legal\n5 days in Review, stale after 14 days')
    expect(screen.getByTestId('attention-total')).toHaveTextContent('4')
    expect(screen.getByRole('button', { name: 'All 4 cards that need attention' })).toHaveTextContent('All 4')
    // A page load is not something the viewer asked for: nothing is announced.
    expect(live()).toBeEmptyDOMElement()
  })

  it('stays in place and says so when nothing needs attention', async () => {
    get.mockResolvedValue(payload([]))
    setup()
    expect(await screen.findByText('Nothing needs attention.')).toBeInTheDocument()
    expect(screen.getByTestId('attention-total')).toHaveTextContent('0')
    expect(screen.queryByTestId('attention-all')).not.toBeInTheDocument()
  })

  it.each([
    ['busy', refusal(503, 'analytics_busy'), 'Analytics is busy right now. Try again in a moment.', true],
    ['timeout', refusal(503, 'analytics_timeout'), 'This took longer than the server allows. Ask your administrator.', false],
    ['too large', refusal(422, 'analytics_too_large'), 'This board has more history than this server is set up to analyze. Ask your administrator.', false],
    ['other', new Error('offline'), "Couldn't load this list.", true],
  ])('words a %s failure, with Retry only where it can help', async (_name, error, text, retry) => {
    get.mockRejectedValue(error)
    setup()
    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(screen.queryAllByRole('button', { name: 'Retry' })).toHaveLength(retry ? 1 : 0)
    expect(screen.queryByTestId('attention-total')).not.toBeInTheDocument()
  })

  it('keeps every row in place as cards change, and updates only on a press', async () => {
    const user = userEvent.setup()
    const { update } = setup()
    await screen.findAllByTestId('attention-item')
    update({ cards: [card(1, { column: 2 }), card(2), card(4), card(9, { blocked_at: '2026-01-01T00:00:00Z' })] })
    expect(items().map((el) => el.textContent)).toEqual(['Card 3 No longer on the board', 'Card 1 Now in Done', 'Card 2 In progress 21 days, longer than most finished cards'])
    expect(items()[0]).toHaveClass('opacity-75')
    expect(items()[0]).toHaveAttribute('aria-disabled', 'true')
    expect(items()[1]).not.toHaveAttribute('aria-disabled')
    expect(strip()).toHaveTextContent('Cards changed')
    expect(live()).toHaveTextContent('Cards changed. The list of cards that need attention is out of date.')
    expect(get).toHaveBeenCalledTimes(1)

    let answer: (data: FlowAttention) => void = () => {}
    get.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    await user.click(screen.getByRole('button', { name: 'Update' }))
    const running = screen.getByRole('button', { name: 'Updating…' })
    expect(running).toHaveAttribute('aria-disabled', 'true')
    await user.click(running)
    expect(get).toHaveBeenCalledTimes(2)
    await act(async () => answer(payload([item(2)])))
    expect(items()).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Update' })).not.toBeInTheDocument()
    expect(live()).toHaveTextContent('1 card needs attention')
    // The pressed button is gone; focus is not dropped to the page.
    expect(all()).toHaveFocus()
  })

  it('keeps the rows and says from when after a failed update', async () => {
    const user = userEvent.setup()
    const { update } = setup()
    await screen.findAllByTestId('attention-item')
    update({ cards: CARDS.slice(0, 4) })
    get.mockRejectedValueOnce(new Error('offline'))
    await user.click(screen.getByRole('button', { name: 'Update' }))
    expect(await screen.findByTestId('attention-state')).toHaveTextContent(/^Couldn't update\. Showing \d{1,2}:\d{2}/)
    expect(items()).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus()
    expect(live()).toHaveTextContent("Couldn't update.")
    // The list says it too, not only offers Retry.
    await user.click(all())
    expect(within(screen.getByRole('dialog')).getByText(/^Couldn't update\. Showing/)).toBeInTheDocument()
  })

  it('lists every card with all its reasons, where it is and the figures behind them', async () => {
    const user = userEvent.setup()
    get.mockResolvedValue(payload([item(1, { reasons: ['past_p85', 'stalled'], column_age_days: 15 }), item(2)], { items_total: 40, waiting_excluded: 2 }))
    setup({ cards: [card(1, { assignee: { id: 9, username: 'ana', display_name: 'Ana' } as never }), card(2)] })
    await user.click(await screen.findByRole('button', { name: 'All 40 cards that need attention' }))
    const panel = screen.getByRole('dialog', { name: 'Needs attention' })
    const rows = within(panel).getAllByTestId('attention-row')
    expect(rows[0]).toHaveFocus()
    expect(rows[0]).toHaveTextContent('Review · Mobile · Ana')
    expect(rows[1]).toHaveTextContent('Review · Mobile · Unassigned')
    expect(within(rows[0]).getByText('In progress 21 days, longer than most finished cards')).toHaveClass('text-danger')
    expect(within(rows[0]).getByText('15 days in Review, stale after 14 days')).toHaveClass('text-warning')
    expect(within(rows[0]).getByText('85% of cards finished in the last 90 days took 8.4 days or less.')).toBeInTheDocument()
    for (const line of ['Showing 2 of 40.', '2 waiting cards not shown. Waiting cards return to this list on their date.', 'Last 90 days. Ignores board filters.']) {
      expect(within(panel).getByText(line)).toBeInTheDocument()
    }
  })

  it('Escape, a second press, Tab off the end, an outside press, a resize and an outside scroll close the panel', async () => {
    const user = userEvent.setup()
    setup()
    await screen.findAllByTestId('attention-item')
    const isOpen = () => screen.queryByTestId('attention-panel') !== null
    await user.click(all())
    expect(all()).toHaveAttribute('aria-expanded', 'true')
    fireEvent.scroll(screen.getByTestId('attention-panel-body'))
    fireEvent.mouseDown(items()[0])
    expect(isOpen()).toBe(true)
    await user.keyboard('{Escape}')
    expect(isOpen()).toBe(false)
    expect(all()).toHaveFocus()
    await user.click(all())
    await user.click(all())
    expect(isOpen()).toBe(false)
    await user.click(all())
    screen.getByRole('button', { name: 'Open in Analytics' }).focus()
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(isOpen()).toBe(false)
    for (const leave of [() => fireEvent.mouseDown(document.body), () => fireEvent(window, new Event('resize')), () => fireEvent.scroll(document)]) {
      await user.click(all())
      expect(isOpen()).toBe(true)
      leave()
      expect(isOpen()).toBe(false)
    }
  })

  it('opens a card from the strip or the list, with focus where the card returns it', async () => {
    const user = userEvent.setup()
    const { onOpenCard, update } = setup()
    await screen.findAllByTestId('attention-item')
    onOpenCard.mockImplementation(() => { opener = document.activeElement })
    let opener: Element | null = null
    await user.click(items()[0])
    expect(onOpenCard).toHaveBeenLastCalledWith(CARDS[2])
    expect(opener).toBe(items()[0])
    await user.click(all())
    await user.click(screen.getAllByTestId('attention-row')[3])
    expect(onOpenCard).toHaveBeenLastCalledWith(CARDS[3])
    expect(opener).toBe(all())
    expect(screen.queryByTestId('attention-panel')).not.toBeInTheDocument()
    // Gone: inert. Finished: still opens.
    update({ cards: [card(1, { column: 2 })] })
    onOpenCard.mockClear()
    await user.click(items()[0])
    expect(onOpenCard).not.toHaveBeenCalled()
    await user.click(items()[1])
    expect(onOpenCard).toHaveBeenCalledTimes(1)
  })

  it('scrolls to a card the board draws before opening it', async () => {
    const user = userEvent.setup()
    const board = document.createElement('div')
    board.setAttribute('data-board-scroll', '')
    board.innerHTML = '<div data-card-id="3"></div>'
    document.body.appendChild(board)
    const face = board.firstElementChild as HTMLElement
    face.getBoundingClientRect = () => ({ width: 10, height: 10, left: 0, top: 0, right: 10, bottom: 10 }) as DOMRect
    face.scrollIntoView = vi.fn()
    // A sticky header covers the card once it has scrolled into view: the board is scrolled clear of it.
    const header = board.appendChild(document.createElement('div'))
    header.style.position = 'sticky'
    header.getBoundingClientRect = () => ({ bottom: 20 }) as DOMRect
    Object.defineProperty(board, 'scrollTop', { value: 100, writable: true })
    document.elementFromPoint = vi.fn().mockReturnValueOnce(header).mockReturnValue(face)
    setup()
    await user.click((await screen.findAllByTestId('attention-item'))[0])
    expect(face.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    expect(board.scrollTop).toBe(72)
    Reflect.deleteProperty(document, 'elementFromPoint')
    board.remove()
  })

  it('goes to Analytics from the list', async () => {
    const user = userEvent.setup()
    const { onOpenAnalytics } = setup()
    await screen.findAllByTestId('attention-item')
    await user.click(all())
    await user.click(screen.getByRole('button', { name: 'Open in Analytics' }))
    expect(onOpenAnalytics).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('attention-panel')).not.toBeInTheDocument()
  })

  it('holds an automatic refresh while the pointer is on it', async () => {
    setup()
    await screen.findAllByTestId('attention-item')
    const at = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at + 16 * 60_000)
    fireEvent.pointerEnter(strip())
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(get).toHaveBeenCalledTimes(1)
    fireEvent.pointerLeave(strip())
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    clock.mockRestore()
  })

  it('holds an automatic refresh while focus is on it, and runs it when focus leaves', async () => {
    setup()
    await screen.findAllByTestId('attention-item')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000)
    act(() => items()[0].focus())
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    expect(get).toHaveBeenCalledTimes(1)
    act(() => items()[0].blur())
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    clock.mockRestore()
  })

  it('keeps focus in the strip when the window crosses 600px, and takes it only from there (#3590)', async () => {
    const { update } = setup()
    await screen.findAllByTestId('attention-item')
    act(() => { items()[0].focus() })
    update({ phone: true })
    expect(all()).toHaveFocus()
    update({ phone: false })
    expect(all()).toHaveFocus()
    act(() => { all().blur() })
    update({ phone: true })
    expect(document.body).toHaveFocus()
  })

  describe('on a phone', () => {
    it('is one button that opens a modal sheet with the same list', async () => {
      const user = userEvent.setup()
      const { update } = setup({ phone: true })
      expect(all()).toHaveTextContent(/^Needs attention$/)
      await waitFor(() => expect(all()).toHaveTextContent('Needs attention · 4'))
      expect(screen.queryByTestId('attention-item')).not.toBeInTheDocument()
      update({ phone: true, cards: CARDS.slice(0, 3) })
      expect(all()).toHaveTextContent('Needs attention · 4 · Cards changed')
      await user.click(all())
      const sheet = screen.getByRole('dialog', { name: 'Needs attention' })
      expect(sheet).toHaveAttribute('aria-modal', 'true')
      expect(within(sheet).getAllByTestId('attention-row')).toHaveLength(4)
      // The one live region is inside the modal sheet while it is open, where a screen reader can hear it.
      expect(sheet).toContainElement(live())
      await user.click(within(sheet).getByRole('button', { name: 'Update' }))
      await waitFor(() => expect(live()).toHaveTextContent('4 cards need attention'))
      await user.click(within(sheet).getByRole('button', { name: 'Close' }))
      expect(all()).toHaveFocus()
      await user.click(all())
      await user.click(screen.getByTestId('attention-scrim'))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('says it could not load, and still opens with Retry', async () => {
      const user = userEvent.setup()
      get.mockRejectedValue(new Error('offline'))
      setup({ phone: true })
      await waitFor(() => expect(all()).toHaveTextContent("Needs attention · couldn't load"))
      await user.click(all())
      expect(within(screen.getByRole('dialog')).getByText("Couldn't load this list.")).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    })
  })
})

describe('useAttentionStripPref (#1358)', () => {
  function Probe({ boardId }: { boardId: number }) {
    const [on, setOn] = useAttentionStripPref(boardId)
    return <button onClick={() => setOn(!on)}>{on ? 'on' : 'off'}</button>
  }
  beforeEach(() => localStorage.clear())

  it('is off by default, and kept per board', () => {
    const { rerender, unmount } = render(<Probe boardId={1} />)
    expect(screen.getByRole('button')).toHaveTextContent('off')
    fireEvent.click(screen.getByRole('button'))
    expect(localStorage.getItem('board:1:attention-strip')).toBe('on')
    rerender(<Probe boardId={2} />)
    expect(screen.getByRole('button')).toHaveTextContent('off')
    unmount()
    render(<Probe boardId={1} />)
    expect(screen.getByRole('button')).toHaveTextContent('on')
    fireEvent.click(screen.getByRole('button'))
    expect(localStorage.getItem('board:1:attention-strip')).toBeNull()
  })

  it('still works for the visit when storage is unavailable', () => {
    const blocked = () => { throw new Error('denied') }
    const spies = (['getItem', 'setItem', 'removeItem'] as const).map((m) => vi.spyOn(Storage.prototype, m).mockImplementation(blocked))
    render(<Probe boardId={1} />)
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByRole('button')).toHaveTextContent('on')
    spies.forEach((s) => s.mockRestore())
  })
})

describe('AttentionStrip panel closed by a resize (#3593)', () => {
  beforeEach(() => {
    resetAttentionQueueCache()
    get.mockReset()
    get.mockResolvedValue(payload([item(3), item(1), item(2), item(4)]))
  })
  const open = async () => {
    const user = userEvent.setup()
    setup()
    await screen.findAllByTestId('attention-item')
    await user.click(all())
  }

  it('moves focus from inside the panel to All N', async () => {
    await open()
    screen.getByRole('button', { name: 'Open in Analytics' }).focus()
    fireEvent(window, new Event('resize'))
    expect(screen.queryByTestId('attention-panel')).toBeNull()
    expect(all()).toHaveFocus()
  })

  it('leaves focus that was elsewhere alone', async () => {
    await open()
    const other = document.body.appendChild(document.createElement('input'))
    other.focus()
    fireEvent(window, new Event('resize'))
    expect(screen.queryByTestId('attention-panel')).toBeNull()
    expect(other).toHaveFocus()
    other.remove()
  })
})

describe('AttentionStrip panel closed by an outside scroll (#3630)', () => {
  beforeEach(() => {
    resetAttentionQueueCache()
    get.mockReset()
    get.mockResolvedValue(payload([item(3), item(1), item(2), item(4)]))
  })

  it('moves focus from inside the panel to All N', async () => {
    const user = userEvent.setup()
    setup()
    await screen.findAllByTestId('attention-item')
    await user.click(all())
    screen.getByRole('button', { name: 'Open in Analytics' }).focus()
    fireEvent.scroll(document.body)
    expect(screen.queryByTestId('attention-panel')).toBeNull()
    expect(all()).toHaveFocus()
  })
})
