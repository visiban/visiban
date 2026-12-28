import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import type { Swimlane, SwimlaneCustomFieldDefinition } from '../types'
import LaneOrderControl from '../components/Board/LaneOrderControl'
import { useSaveBoardOrder, BOARD_ORDER_UNDO_MS } from '../components/Board/useSaveBoardOrder'
import { useLaneSort } from '../hooks/useLaneSort'
import client from '../api/client'
import type { LaneViewApi } from '../hooks/useLaneView'
import type { ToastInput } from '../utils/toastQueue'
import { boardOrderFilterLabels } from '../components/Board/filterChips'
import { boardOrderAudience, boardOrderActivityText, boardOrderHeading, boardOrderPreview, recordedSortField, restoredBoardOrder, sortDependsOnCards } from '../utils/boardOrder'
import BoardActivityDrawer, { type ActivityEntry } from '../components/Board/BoardActivityDrawer'
import { laneSortOptions, newLaneSort, type LaneSortOption } from '../utils/laneSort'

// #2699 — "Save as board order": admins commit the order shown as the shared order.

const lane = (id: number, name: string, extra: Partial<Swimlane> = {}): Swimlane =>
  ({ id, name, position: id, color: '#888888', custom_field_values: [], wip_limit: null, limit_column_ids: null, effective_health_status: null, ...extra }) as Swimlane
const priority = { id: 7, name: 'Priority', field_type: 'dropdown', choices: ['Critical', 'High', 'Low'], is_admin_only: false } as SwimlaneCustomFieldDefinition
const START = [
  lane(1, 'Alpha', { custom_field_values: [{ field_definition: 7, value: 'Low' }] }),
  lane(2, 'Bravo', { custom_field_values: [{ field_definition: 7, value: 'Critical' }] }),
  lane(3, 'Charlie'),
]

function Harness({ isAdmin, notify, hidden = new Set<number>(), cardFilterLabels = [], cardFilterRecord, restoreFrom, start = START, frames, url, laneFieldDefs = [priority], personal = null }: {
  isAdmin: boolean; laneFieldDefs?: SwimlaneCustomFieldDefinition[]; notify: (t: ToastInput) => number; hidden?: Set<number>; cardFilterLabels?: string[]; cardFilterRecord?: string[]
  /** The `previous_order` of a board-order Activity entry: renders a Restore opener (#2699, canvas 3f). */
  restoreFrom?: number[]; start?: Swimlane[]
  /** Receives the board's lane setter, to land a teammate's reorder frame as the socket handler would. */
  frames?: { apply?: (lanes: Swimlane[]) => void }
  /** Reads the board URL and adds a param to it, as a filter applied after a save would. */
  url?: { params?: URLSearchParams; add?: (key: string, value: string) => void }
  personal?: LaneViewApi | null
}) {
  const [lanes, setLanes] = useState<Swimlane[]>(start)
  if (frames) frames.apply = setLanes
  const [searchParams, setSearchParams] = useSearchParams()
  if (url) {
    url.params = searchParams
    url.add = (key, value) => setSearchParams((prev) => { const next = new URLSearchParams(prev); next.set(key, value); return next })
  }
  const state = useLaneSort({ swimlanes: lanes, laneFieldDefs, cardFieldDefs: [], isAdmin, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams, personal })
  const save = useSaveBoardOrder({
    boardId: 5, swimlanes: lanes, laneSort: state, memberCount: 14, hiddenLaneIds: hidden, cardFilterLabels, cardFilterRecord,
    applySwimlaneOrder: setLanes, notify,
  })
  return (
    <>
      <LaneOrderControl state={state} lanes={lanes} isAdmin={isAdmin} onSaveAsBoardOrder={isAdmin ? save.open : undefined} />
      {restoreFrom && (
        <button type="button" data-testid="restore-opener" onClick={() => save.openRestore(restoreFrom, () => document.querySelector<HTMLElement>('[data-testid="restore-opener"]'))}>
          Restore previous board order
        </button>
      )}
      {save.dialog}
      <ol aria-label="board">{lanes.map((l) => <li key={l.id}>{l.name}</li>)}</ol>
    </>
  )
}

const renderAt = (url: string, props: Parameters<typeof Harness>[0]) =>
  render(<MemoryRouter initialEntries={[url]}><Harness {...props} /></MemoryRouter>)
const boardOrder = () => within(screen.getByRole('list', { name: 'board' })).getAllByRole('listitem').map((li) => li.textContent)
const SORTED = '/b/5?lsort=f%3A7'

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /^Lanes: Sorted by Priority/ }))
  await user.click(screen.getByRole('button', { name: 'Save as board order…' }))
  return screen.getByRole('dialog', { name: 'Save this as the board order?' })
}

const lanesInOrder = (ids: number[]) => ids.map((id) => START.find((l) => l.id === id)!)
const conflict = (data: unknown) => Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409, data } })

afterEach(() => { vi.restoreAllMocks() })

describe('Save as board order (#2699)', () => {
  it('shows the action only to admins and only while a sort is on', async () => {
    const user = userEvent.setup()
    const { unmount } = renderAt('/b/5', { isAdmin: true, notify: vi.fn() })
    await user.click(screen.getByRole('button', { name: /^Lanes: Board order/ }))
    expect(screen.queryByRole('button', { name: 'Save as board order…' })).not.toBeInTheDocument()
    unmount()
    renderAt(SORTED, { isAdmin: false, notify: vi.fn() })
    await user.click(screen.getByRole('button', { name: /^Lanes: Sorted by Priority/ }))
    expect(screen.queryByRole('button', { name: 'Save as board order…' })).not.toBeInTheDocument()
    expect(screen.getByText('Only board admins can change the board order for everyone.')).toBeInTheDocument()
  })

  it('previews every lane with its move in words, member count and hidden lanes; focus starts on Save', async () => {
    const user = userEvent.setup()
    renderAt(SORTED, { isAdmin: true, notify: vi.fn(), hidden: new Set([3]) })
    const dialog = await openDialog(user)
    expect(within(dialog).getByText('This changes the lane order for all 14 members. People who sort their own view keep their sort.')).toBeInTheDocument()
    expect(within(dialog).getByText('New board order · Priority, Critical → Low')).toBeInTheDocument()
    const rows = within(within(dialog).getByRole('list', { name: 'New board order' })).getAllByRole('listitem').map((li) => li.textContent)
    expect(rows).toEqual(['1BravoUp 1', '2AlphaDown 1', '3CharlieHidden by filter · No priorityStays 3rd'])
    expect(within(dialog).getByText(/Includes 1 lane your filters are hiding\./)).toBeInTheDocument()
    // No card filter line for a lane-field sort.
    expect(dialog.querySelector('[data-card-filter-line]')).toBeNull()
    expect(within(dialog).getByRole('button', { name: 'Save board order' })).toHaveFocus()
  })

  it('saves the order shown in one request, turns the sort off, and Undo restores the order and the sort', async () => {
    const notify = vi.fn<(t: ToastInput) => number>(() => 1)
    const post = vi.spyOn(client, 'post')
      .mockResolvedValueOnce({ data: lanesInOrder([2, 1, 3]) })
      .mockResolvedValueOnce({ data: lanesInOrder([1, 2, 3]) })
    const user = userEvent.setup()
    renderAt(SORTED, { isAdmin: true, notify })
    const dialog = await openDialog(user)
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Save this as the board order?' })).not.toBeInTheDocument())
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith('/api/v1/boards/5/swimlanes/reorder/', {
      order: [2, 1, 3], expected_order: [1, 2, 3], board_order: { reason: 'sort', sort_field: 'Priority', card_filters: [] },
    })
    expect(boardOrder()).toEqual(['Bravo', 'Alpha', 'Charlie'])
    // The sort is off: the board order now is that order.
    // The router turns the sort off in a transition that can commit after the dialog closes (same race as the Undo half below).
    const trigger = await screen.findByRole('button', { name: /^Lanes: Board order/ })
    await waitFor(() => expect(trigger).toHaveFocus())
    const toast = notify.mock.calls[0][0]
    expect(toast).toMatchObject({ title: 'Board order saved for all 14 members.', durationMs: BOARD_ORDER_UNDO_MS, action: { label: 'Undo' } })
    await toast.action!.onAction()
    expect(post).toHaveBeenLastCalledWith('/api/v1/boards/5/swimlanes/reorder/', {
      order: [1, 2, 3], expected_order: [2, 1, 3], board_order: { reason: 'undo' },
    })
    await waitFor(() => expect(boardOrder()).toEqual(['Alpha', 'Bravo', 'Charlie']))
    // The router applies the restored sort in a transition, which can commit after the lane order.
    expect(await screen.findByRole('button', { name: /^Lanes: Sorted by Priority/ })).toBeInTheDocument()
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Board order restored.' }))
  })

  it('Undo after My view was turned on restores the board order only, never the sort into My view (#2705)', async () => {
    const notify = vi.fn<(t: ToastInput) => number>(() => 1)
    vi.spyOn(client, 'post')
      .mockResolvedValueOnce({ data: lanesInOrder([2, 1, 3]) })
      .mockResolvedValueOnce({ data: lanesInOrder([1, 2, 3]) })
    const write = vi.fn()
    const api = (on: boolean) => ({
      status: 'ready', view: on ? { is_active: true, kind: 'manual', sort: null, lane_ids: [3, 2, 1] } : null, loadFailures: 0, retrying: false, saveFailures: 0,
      boardOrderChange: null, newLanes: new Set(), waiting: false, write, reset: vi.fn(), retryLoad: vi.fn(), lateView: false, applyLate: vi.fn(), noticeLanes: vi.fn(), ownLane: vi.fn(),
      noteBoardOrderChange: vi.fn(), refreshBoardOrderChange: vi.fn(), boardOrderSeen: vi.fn(),
    }) as LaneViewApi
    const url: { params?: URLSearchParams } = {}
    const tree = (on: boolean) => <MemoryRouter initialEntries={[SORTED]}><Harness isAdmin notify={notify} url={url} personal={api(on)} /></MemoryRouter>
    const user = userEvent.setup()
    const { rerender } = render(tree(false))
    await user.click(within(await openDialog(user)).getByRole('button', { name: 'Save board order' }))
    await waitFor(() => expect(url.params?.has('lsort')).toBe(false))
    rerender(tree(true))
    expect(screen.getByRole('button', { name: 'Lanes: My view, my order. Change lane order' })).toBeInTheDocument()
    await act(async () => { await notify.mock.calls[0][0].action!.onAction() })
    expect(boardOrder()).toEqual(['Alpha', 'Bravo', 'Charlie'])
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Board order restored.' }))
    expect(write).not.toHaveBeenCalled()
    expect(url.params?.has('lsort')).toBe(false)
  })

  it('Undo keeps what was added to the URL after the save', async () => {
    const notify = vi.fn<(t: ToastInput) => number>(() => 1)
    vi.spyOn(client, 'post')
      .mockResolvedValueOnce({ data: lanesInOrder([2, 1, 3]) })
      .mockResolvedValueOnce({ data: lanesInOrder([1, 2, 3]) })
    const url: { params?: URLSearchParams; add?: (key: string, value: string) => void } = {}
    const user = userEvent.setup()
    renderAt(SORTED, { isAdmin: true, notify, url })
    const dialog = await openDialog(user)
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    await waitFor(() => expect(url.params?.has('lsort')).toBe(false))
    act(() => url.add!('q', 'renewal'))
    await waitFor(() => expect(url.params?.get('q')).toBe('renewal'))
    await act(async () => { await notify.mock.calls[0][0].action!.onAction() })
    await waitFor(() => expect(url.params?.get('lsort')).toBe('f:7'))
    expect(url.params?.get('q')).toBe('renewal')
  })

  it('names the card filters when they shape a card-based sort, and records them on the save', async () => {
    const post = vi.spyOn(client, 'post').mockResolvedValueOnce({ data: START })
    const user = userEvent.setup()
    renderAt('/b/5?lsort=card_count', { isAdmin: true, notify: vi.fn(), cardFilterLabels: ['Label: Renewal'] })
    await user.click(screen.getByRole('button', { name: /^Lanes: Sorted by Card count/ }))
    await user.click(screen.getByRole('button', { name: 'Save as board order…' }))
    const dialog = screen.getByRole('dialog', { name: 'Save this as the board order?' })
    expect(dialog.querySelector('[data-card-filter-line]')).toHaveTextContent('Card count is counting only cards that match your filters: Label: Renewal.')
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    expect(post).toHaveBeenCalledWith('/api/v1/boards/5/swimlanes/reorder/', expect.objectContaining({
      board_order: { reason: 'sort', sort_field: 'Card count', card_filters: ['Label: Renewal'] },
    }))
  })

  it('the dialog names a parent card and lane, but the saved record does not', async () => {
    const post = vi.spyOn(client, 'post').mockResolvedValueOnce({ data: START })
    const user = userEvent.setup()
    const chips = [
      { key: 'parent', label: 'Parent: Secret merger' },
      { key: 'parent-lane', label: 'Parent lane: Legal (M&A board)' },
      { key: 'label:3', label: 'Renewal' },
    ]
    const labels = boardOrderFilterLabels(chips, 41)
    renderAt('/b/5?lsort=card_count', { isAdmin: true, notify: vi.fn(), cardFilterLabels: labels.shown, cardFilterRecord: labels.sent })
    await user.click(screen.getByRole('button', { name: /^Lanes: Sorted by Card count/ }))
    await user.click(screen.getByRole('button', { name: 'Save as board order…' }))
    const dialog = screen.getByRole('dialog', { name: 'Save this as the board order?' })
    expect(dialog.querySelector('[data-card-filter-line]')).toHaveTextContent('Parent: Secret merger, Parent lane: Legal (M&A board)')
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    expect(post).toHaveBeenCalledWith('/api/v1/boards/5/swimlanes/reorder/', expect.objectContaining({
      board_order: { reason: 'sort', sort_field: 'Card count', card_filters: ['Parent: a specific card', 'Parent lane: a specific lane', 'Label: Renewal'] },
    }))
    const body = JSON.stringify(post.mock.calls[0][1])
    expect(body).not.toContain('Secret merger')
    expect(body).not.toContain('Legal')
    expect(body).not.toContain('M&A board')
  })

  it('an Undo refused with 409 applies the board\'s order, leaves the sort off, and says Undo did not apply', async () => {
    const notify = vi.fn<(t: ToastInput) => number>(() => 1)
    vi.spyOn(client, 'post').mockResolvedValueOnce({ data: lanesInOrder([2, 1, 3]) })
      .mockRejectedValueOnce(conflict({ changed_by: null, swimlanes: lanesInOrder([3, 2, 1]) }))
    const user = userEvent.setup()
    renderAt(SORTED, { isAdmin: true, notify })
    await user.click(within(await openDialog(user)).getByRole('button', { name: 'Save board order' }))
    await waitFor(() => expect(notify).toHaveBeenCalled())
    await act(async () => { await notify.mock.calls[0][0].action!.onAction() })
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({
      variant: 'danger', title: 'Undo did not apply: another admin changed the board order since. The board shows their order.',
    }))
    expect(boardOrder()).toEqual(['Charlie', 'Bravo', 'Alpha'])
    expect(screen.getByRole('button', { name: /^Lanes: Board order/ })).toBeInTheDocument()
  })

  it('a failed undo says so', async () => {
    const notify = vi.fn<(t: ToastInput) => number>(() => 1)
    vi.spyOn(client, 'post').mockResolvedValueOnce({ data: lanesInOrder([2, 1, 3]) }).mockRejectedValueOnce(new Error('down'))
    const user = userEvent.setup()
    renderAt(SORTED, { isAdmin: true, notify })
    await user.click(within(await openDialog(user)).getByRole('button', { name: 'Save board order' }))
    await waitFor(() => expect(notify).toHaveBeenCalled())
    await notify.mock.calls[0][0].action!.onAction()
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ variant: 'danger', title: 'Failed to undo. Please try again.' }))
  })

  it('a failure keeps the dialog open and the sort on, and announces it', async () => {
    let fail!: (e: unknown) => void
    vi.spyOn(client, 'post').mockReturnValueOnce(new Promise((_, rej) => { fail = rej }))
    const user = userEvent.setup()
    renderAt(SORTED, { isAdmin: true, notify: vi.fn() })
    const dialog = await openDialog(user)
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    // In flight: both buttons aria-disabled, Escape held.
    const saving = within(dialog).getByRole('button', { name: 'Saving…' })
    expect(saving).toHaveAttribute('aria-disabled', 'true')
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveAttribute('aria-disabled', 'true')
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: 'Save this as the board order?' })).toBeInTheDocument()
    fail(new Error('down'))
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Failed to save board order. Please try again.'))
    expect(screen.getByRole('button', { name: /^Lanes: Sorted by Priority/ })).toBeInTheDocument()
    expect(boardOrder()).toEqual(['Alpha', 'Bravo', 'Charlie'])
  })

  it('a conflict rebuilds the preview from the new order and names who changed it', async () => {
    const post = vi.spyOn(client, 'post').mockRejectedValueOnce(conflict({ code: 'board_order_changed', changed_by: 'Dana Okafor', swimlanes: lanesInOrder([3, 2, 1]) }))
    const user = userEvent.setup()
    renderAt(SORTED, { isAdmin: true, notify: vi.fn() })
    const dialog = await openDialog(user)
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent("Dana Okafor changed the board order a moment ago. The preview now starts from Dana Okafor's order."))
    expect(boardOrder()).toEqual(['Charlie', 'Bravo', 'Alpha'])
    const rows = within(within(dialog).getByRole('list', { name: 'New board order' })).getAllByRole('listitem').map((li) => li.textContent)
    expect(rows).toEqual(['1BravoUp 1', '2AlphaUp 1', '3CharlieNo priorityDown 2'])
    // Saving again sends the order the new preview was built from.
    post.mockResolvedValueOnce({ data: lanesInOrder([2, 1, 3]) })
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    expect(post).toHaveBeenLastCalledWith('/api/v1/boards/5/swimlanes/reorder/', expect.objectContaining({ expected_order: [3, 2, 1] }))
  })

  it('a teammate\'s reorder frame landing while the dialog is open is sent as changed, not as expected', async () => {
    // The frame moved Charlie up; the server's order is now [3, 1, 2], so it refuses a save that expected [1, 2, 3].
    const post = vi.spyOn(client, 'post').mockRejectedValueOnce(conflict({ code: 'board_order_changed', changed_by: 'Dana Okafor', swimlanes: lanesInOrder([3, 1, 2]) }))
    const frames: { apply?: (lanes: Swimlane[]) => void } = {}
    const user = userEvent.setup()
    renderAt(SORTED, { isAdmin: true, notify: vi.fn(), frames })
    const dialog = await openDialog(user)
    act(() => frames.apply!(lanesInOrder([3, 1, 2])))
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    // The order the dialog opened on, not the frame's order read at click time.
    expect(post).toHaveBeenLastCalledWith('/api/v1/boards/5/swimlanes/reorder/', expect.objectContaining({ order: [2, 1, 3], expected_order: [1, 2, 3] }))
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Dana Okafor changed the board order a moment ago.'))
    // The admin decides again; the next try expects the order the 409 named.
    post.mockResolvedValueOnce({ data: lanesInOrder([2, 1, 3]) })
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    expect(post).toHaveBeenLastCalledWith('/api/v1/boards/5/swimlanes/reorder/', expect.objectContaining({ expected_order: [3, 1, 2] }))
  })

  it('a conflict with no recorded changer still explains itself', async () => {
    vi.spyOn(client, 'post').mockRejectedValueOnce(conflict({ changed_by: null }))
    const user = userEvent.setup()
    renderAt(SORTED, { isAdmin: true, notify: vi.fn() })
    const dialog = await openDialog(user)
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Another admin changed the board order a moment ago.'))
  })

  it('Cancel closes and returns focus to the Lanes control without a request', async () => {
    const post = vi.spyOn(client, 'post')
    const user = userEvent.setup()
    renderAt(SORTED, { isAdmin: true, notify: vi.fn() })
    const dialog = await openDialog(user)
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog', { name: 'Save this as the board order?' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: /^Lanes: Sorted by Priority/ })).toHaveFocus())
    expect(post).not.toHaveBeenCalled()
  })
})

describe('boardOrder helpers (#2699)', () => {
  const count = { key: 'count', label: 'Card count', group: 'Computed', kind: 'count', directions: ['Most first', 'Fewest first'], alwaysHasValue: true } as LaneSortOption
  const name = { key: 'name', label: 'Name', group: 'Lane', kind: 'text', directions: ['A → Z', 'Z → A'], alwaysHasValue: true } as LaneSortOption

  it('marks pinned lanes and never calls a pinned lane valueless', () => {
    const rows = boardOrderPreview(START, [START[2], START[0], START[1]], { pins: [3], hiddenIds: new Set(), noValueIds: new Set([3]), fieldLabel: 'Priority' })
    expect(rows.map((r) => [r.delta, r.notes])).toEqual([['Up 2', ['Pinned']], ['Down 1', []], ['Down 1', []]])
  })

  it('card-based keys depend on the card filter; others do not', () => {
    expect(sortDependsOnCards(count)).toBe(true)
    expect(sortDependsOnCards({ ...count, kind: 'sum' })).toBe(true)
    expect(sortDependsOnCards(name)).toBe(false)
    expect(sortDependsOnCards(undefined)).toBe(false)
  })

  it('heading names the tie-breaker', () => {
    const sort = { key: 'count', reverse: true, thenBy: 'name', emptyFirst: false, pins: [], keepSorted: true }
    expect(boardOrderHeading(sort, [count, name])).toBe('New board order · Card count, Fewest first, then Name')
    expect(boardOrderHeading({ ...sort, key: 'gone' }, [count])).toBe('New board order')
  })

  it('words the Activity entry for a save, a filtered save, an undo and a restore', () => {
    const base = { reason: 'sort' as const, sort_field: 'Card count', card_filters: [], lanes_moved: 4, previous_order: [], actor_name: 'Jordan Diaz' }
    expect(boardOrderActivityText(base)).toBe('changed the board order: sorted by Card count, 4 lanes moved.')
    expect(boardOrderActivityText({ ...base, card_filters: ['Label: Renewal'] })).toBe('changed the board order: sorted by Card count, counting cards matching Label: Renewal, 4 lanes moved.')
    expect(boardOrderActivityText({ ...base, reason: 'undo' })).toBe('undid a board order change.')
    expect(boardOrderActivityText({ ...base, reason: 'restore', lanes_moved: 1 })).toBe('restored the previous board order: 1 lane moved.')
    // #2701: a lane moved by hand, by drag or keyboard.
    expect(boardOrderActivityText({ ...base, reason: 'manual', sort_field: null, lanes_moved: 2 })).toBe('changed the board order: 2 lanes moved.')
  })
})

describe('Restore previous board order (#2699, canvas 3f)', () => {
  const DELTA = lane(4, 'Delta')
  const NOW_LANES = [lane(3, 'Charlie'), START[0], DELTA, START[1]]

  it('places lanes added since at the end and skips deleted ones', () => {
    // Previous order named lane 9, since deleted; Delta (4) was created since.
    expect(restoredBoardOrder([2, 9, 1, 3], NOW_LANES).map((l) => l.id)).toEqual([2, 1, 3, 4])
    expect(restoredBoardOrder([], NOW_LANES).map((l) => l.id)).toEqual([3, 1, 4, 2])
  })

  it('opens the same confirmation with a preview of the earlier order, writes it and records a restore', async () => {
    const notify = vi.fn<(t: ToastInput) => number>(() => 1)
    const post = vi.spyOn(client, 'post').mockResolvedValueOnce({ data: [START[1], START[0], NOW_LANES[0], DELTA] })
    const user = userEvent.setup()
    renderAt('/b/5', { isAdmin: true, notify, restoreFrom: [2, 9, 1, 3], start: NOW_LANES })
    await user.click(screen.getByRole('button', { name: 'Restore previous board order' }))
    const dialog = screen.getByRole('dialog', { name: 'Save this as the board order?' })
    expect(within(dialog).getByText('New board order')).toBeInTheDocument()
    const rows = within(within(dialog).getByRole('list', { name: 'New board order' })).getAllByRole('listitem').map((li) => li.textContent)
    expect(rows).toEqual(['1BravoUp 3', '2AlphaStays 2nd', '3CharlieDown 2', '4DeltaDown 1'])
    // A restore writes an earlier order with no pins, so the pinned note is not shown.
    expect(within(dialog).queryByText(/Pinned lanes are saved at the top/)).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Save board order' })).toHaveFocus()
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(post).toHaveBeenCalledWith('/api/v1/boards/5/swimlanes/reorder/', {
      order: [2, 1, 3, 4], expected_order: [3, 1, 4, 2], board_order: { reason: 'restore' },
    })
    expect(boardOrder()).toEqual(['Bravo', 'Alpha', 'Charlie', 'Delta'])
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Board order restored.' }))
    expect(screen.getByTestId('restore-opener')).toHaveFocus()
  })

  it('a conflict rebuilds the restore preview from the new order and names who changed it', async () => {
    const post = vi.spyOn(client, 'post').mockRejectedValueOnce(conflict({ code: 'board_order_changed', changed_by: 'Dana Okafor', swimlanes: [DELTA, START[0], START[1], NOW_LANES[0]] }))
    const user = userEvent.setup()
    renderAt('/b/5', { isAdmin: true, notify: vi.fn(), restoreFrom: [2, 1, 3], start: NOW_LANES })
    await user.click(screen.getByRole('button', { name: 'Restore previous board order' }))
    const dialog = screen.getByRole('dialog', { name: 'Save this as the board order?' })
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Dana Okafor changed the board order a moment ago.'))
    const rows = within(within(dialog).getByRole('list', { name: 'New board order' })).getAllByRole('listitem').map((li) => li.textContent)
    expect(rows).toEqual(['1BravoUp 2', '2AlphaStays 2nd', '3CharlieUp 1', '4DeltaDown 3'])
    post.mockRejectedValueOnce(new Error('offline'))
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Failed to save board order. Please try again.'))
    expect(post).toHaveBeenLastCalledWith('/api/v1/boards/5/swimlanes/reorder/', expect.objectContaining({ expected_order: [4, 1, 2, 3] }))
  })

  it('a teammate\'s reorder frame landing while the restore dialog is open is sent as changed, not as expected', async () => {
    const post = vi.spyOn(client, 'post').mockRejectedValueOnce(conflict({ code: 'board_order_changed', changed_by: 'Dana Okafor', swimlanes: [DELTA, START[0], START[1], NOW_LANES[0]] }))
    const frames: { apply?: (lanes: Swimlane[]) => void } = {}
    const user = userEvent.setup()
    renderAt('/b/5', { isAdmin: true, notify: vi.fn(), restoreFrom: [2, 1, 3], start: NOW_LANES, frames })
    await user.click(screen.getByRole('button', { name: 'Restore previous board order' }))
    const dialog = screen.getByRole('dialog', { name: 'Save this as the board order?' })
    act(() => frames.apply!([DELTA, START[0], START[1], NOW_LANES[0]]))
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    expect(post).toHaveBeenLastCalledWith('/api/v1/boards/5/swimlanes/reorder/', expect.objectContaining({ expected_order: [3, 1, 4, 2] }))
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('Dana Okafor changed the board order a moment ago.'))
    post.mockResolvedValueOnce({ data: [START[1], START[0], NOW_LANES[0], DELTA] })
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    expect(post).toHaveBeenLastCalledWith('/api/v1/boards/5/swimlanes/reorder/', expect.objectContaining({ expected_order: [4, 1, 2, 3] }))
  })

  it('the Activity entry offers Restore only when the host passes it (reorder permission)', async () => {
    const entry: ActivityEntry = {
      id: 'board-order-41', timestamp: new Date(Date.now() - 60_000), kind: 'board', actor: 'Jordan Diaz',
      headline: 'changed the board order: sorted by Priority, 4 lanes moved.', detail: '', previousOrder: [2, 1, 3],
    }
    const onRestore = vi.fn()
    const user = userEvent.setup()
    const { rerender } = render(<BoardActivityDrawer feed={[entry]} onClose={vi.fn()} onOpenHistory={vi.fn()} onRestoreBoardOrder={onRestore} />)
    expect(screen.getByText('changed the board order: sorted by Priority, 4 lanes moved.')).toBeInTheDocument()
    const button = screen.getByRole('button', { name: 'Restore previous board order' })
    await user.click(button)
    expect(onRestore).toHaveBeenCalledWith([2, 1, 3], expect.any(Function))
    expect(onRestore.mock.calls[0][1]()).toBe(button)
    // A member sees the entry without the button.
    rerender(<BoardActivityDrawer feed={[entry]} onClose={vi.fn()} onOpenHistory={vi.fn()} />)
    expect(screen.getByText('changed the board order: sorted by Priority, 4 lanes moved.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore previous board order' })).not.toBeInTheDocument()
  })

  it('dropping the sort closes the dialog, and the sort coming back does not reopen it', async () => {
    function Droppable() {
      const [lanes, setLanes] = useState<Swimlane[]>(START)
      const [searchParams, setSearchParams] = useSearchParams()
      const laneSort = useLaneSort({ swimlanes: lanes, laneFieldDefs: [priority], cardFieldDefs: [], isAdmin: true, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams })
      const save = useSaveBoardOrder({ boardId: 5, swimlanes: lanes, laneSort, memberCount: 2, hiddenLaneIds: new Set(), cardFilterLabels: [], applySwimlaneOrder: setLanes, notify: vi.fn() })
      const [saved, setSaved] = useState(laneSort.sort)
      return (
        <>
          <LaneOrderControl state={laneSort} lanes={lanes} isAdmin onSaveAsBoardOrder={save.open} />
          {save.dialog}
          <button type="button" onClick={() => { setSaved(laneSort.sort); laneSort.setSort(null) }}>Drop sort</button>
          <button type="button" onClick={() => laneSort.setSort(saved)}>Sort again</button>
        </>
      )
    }
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={[SORTED]}><Droppable /></MemoryRouter>)
    await openDialog(user)
    fireEvent.click(screen.getByRole('button', { name: 'Drop sort', hidden: true }))
    expect(screen.queryByRole('dialog', { name: 'Save this as the board order?' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Sort again' }))
    expect(screen.getByRole('button', { name: /^Lanes: Sorted by Priority/ })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Save this as the board order?' })).toBeNull()
  })

  it('saves the order shown when it differs from the computed sort (a held or frozen live order, #2700)', async () => {
    const post = vi.spyOn(client, 'post').mockResolvedValueOnce({ data: lanesInOrder([3, 1, 2]) })
    function Frozen() {
      const [lanes, setLanes] = useState<Swimlane[]>(START)
      const [searchParams, setSearchParams] = useSearchParams()
      const state = useLaneSort({ swimlanes: lanes, laneFieldDefs: [priority], cardFieldDefs: [], isAdmin: true, cards: [], columns: [], shownCardIds: null, searchParams, setSearchParams })
      const save = useSaveBoardOrder({ boardId: 5, swimlanes: lanes, laneSort: state, memberCount: 2, hiddenLaneIds: new Set(), cardFilterLabels: [], applySwimlaneOrder: setLanes, notify: vi.fn(), shownOrder: lanesInOrder([3, 1, 2]) })
      return <><LaneOrderControl state={state} lanes={lanes} isAdmin onSaveAsBoardOrder={save.open} />{save.dialog}</>
    }
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={[SORTED]}><Frozen /></MemoryRouter>)
    const dialog = await openDialog(user)
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    expect(post).toHaveBeenCalledWith('/api/v1/boards/5/swimlanes/reorder/', expect.objectContaining({ order: [3, 1, 2] }))
  })
})

describe('boardOrderFilterLabels (#2699)', () => {
  it('keeps Any parent and No parent, drops lane chips, and fits the server limits', () => {
    expect(boardOrderFilterLabels([{ key: 'parent', label: 'Parent: Any parent' }], 'any').sent).toEqual(['Parent: Any parent'])
    expect(boardOrderFilterLabels([{ key: 'parent', label: 'Parent: No parent' }], 'none').sent).toEqual(['Parent: No parent'])
    expect(boardOrderFilterLabels([{ key: 'lane:1', label: 'Region is EU' }], undefined)).toEqual({ shown: [], sent: [] })
    const long = boardOrderFilterLabels([{ key: 'label:1', label: `x${'y'.repeat(400)}\u0000` }], undefined).sent
    expect(long[0]).toHaveLength(200)
    expect(long[0]).not.toContain('\u0000')
    const many = Array.from({ length: 25 }, (_, i) => ({ key: `label:${i}`, label: `L${i}` }))
    const out = boardOrderFilterLabels(many, undefined)
    expect(out.shown).toHaveLength(25)
    expect(out.sent).toHaveLength(20)
  })
})

describe('boardOrderAudience (#2699)', () => {
  it('says 1 member, all N members, or everyone when the count is unknown', () => {
    expect(boardOrderAudience(1)).toBe('1 member')
    expect(boardOrderAudience(14)).toBe('all 14 members')
    expect(boardOrderAudience(0)).toBe('everyone')
  })
})

// #2886 — a saved sort whose primary or "then by" key is an admin-only lane field records no field name.
describe('Save as board order: recorded sort field (#2886)', () => {
  const budget = { id: 8, name: 'Budget', field_type: 'number', choices: [], is_admin_only: true } as unknown as SwimlaneCustomFieldDefinition
  const FIELDS = [priority, budget]
  const LANES = [
    lane(1, 'Alpha', { custom_field_values: [{ field_definition: 7, value: 'Low' }, { field_definition: 8, value: '5' }] }),
    lane(2, 'Bravo', { custom_field_values: [{ field_definition: 7, value: 'Low' }, { field_definition: 8, value: '9' }] }),
    lane(3, 'Charlie', { custom_field_values: [{ field_definition: 7, value: 'Critical' }, { field_definition: 8, value: '1' }] }),
  ]

  async function saveAt(url: string) {
    const post = vi.spyOn(client, 'post').mockResolvedValueOnce({ data: LANES })
    const user = userEvent.setup()
    renderAt(url, { isAdmin: true, notify: vi.fn(), laneFieldDefs: FIELDS, start: LANES })
    await user.click(screen.getByRole('button', { name: /^Lanes: Sorted by/ }))
    await user.click(screen.getByRole('button', { name: 'Save as board order…' }))
    const dialog = screen.getByRole('dialog', { name: 'Save this as the board order?' })
    await user.click(within(dialog).getByRole('button', { name: 'Save board order' }))
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
    return post.mock.calls[0][1] as { order: number[]; board_order: { reason: string; sort_field: string | null; card_filters: string[] } }
  }

  it('records null when the primary key is an admin-only lane field, and saves the sorted order', async () => {
    const body = await saveAt('/b/5?lsort=f%3A8')
    expect(body.board_order).toEqual({ reason: 'sort', sort_field: null, card_filters: [] })
    expect(body.order).toEqual([2, 1, 3])
  })

  it('records null when the "then by" key is an admin-only lane field', async () => {
    const body = await saveAt('/b/5?lsort=f%3A7&lsort_then=f%3A8')
    expect(body.board_order).toEqual({ reason: 'sort', sort_field: null, card_filters: [] })
    expect(body.order).toEqual([3, 2, 1])
  })

  it('records the label when neither key is an admin-only lane field', async () => {
    const body = await saveAt('/b/5?lsort=f%3A7&lsort_then=name')
    expect(body.board_order).toEqual({ reason: 'sort', sort_field: 'Priority', card_filters: [] })
  })

  it('marks only admin-only lane fields on the sort options', () => {
    const opts = laneSortOptions(FIELDS, [], true)
    expect(opts.filter((o) => o.adminOnly).map((o) => o.key)).toEqual(['f:8'])
    // A member never gets the option at all.
    expect(laneSortOptions(FIELDS, [], false).some((o) => o.key === 'f:8')).toBe(false)
  })

  it('recordedSortField: label, null for an admin-only key, null for an unknown key', () => {
    const opts = laneSortOptions(FIELDS, [], true)
    expect(recordedSortField(newLaneSort('f:7'), opts)).toBe('Priority')
    expect(recordedSortField(newLaneSort('f:8'), opts)).toBeNull()
    expect(recordedSortField({ ...newLaneSort('name'), thenBy: 'f:8' }, opts)).toBeNull()
    expect(recordedSortField(newLaneSort('f:99'), opts)).toBeNull()
  })

  it('Activity reads "sorted by a field" for a recorded null', () => {
    expect(boardOrderActivityText({ reason: 'sort', sort_field: null, card_filters: [], lanes_moved: 2, previous_order: [1, 2], actor_name: 'Ada' }))
      .toBe('changed the board order: sorted by a field, 2 lanes moved.')
  })
})
