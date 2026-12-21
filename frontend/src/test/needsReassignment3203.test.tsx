import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, renderHook, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import CardItem from '../components/Card/CardItem'
import FilterRowEditor from '../components/Board/FilterRowEditor'
import { EMPTY_FILTER } from '../components/Board/FilterBar'
import { buildFilterChips } from '../components/Board/filterChips'
import {
  NEEDS_REASSIGNMENT_ASSIGNEE, NeedsReassignmentContext, needsReassignmentReasonText, withoutNeedsReassignment,
} from '../components/Board/needsReassignment'
import { filterCards } from '../utils/filterCards'
import { NEEDS_REASSIGNMENT_REFRESH_MS, useBoardNeedsReassignment } from '../hooks/useBoardNeedsReassignment'
import { getBoardNeedsReassignment } from '../api/reassignment'
import client from '../api/client'
import type { BoardFull, Card, NeedsReassignmentReason } from '../types'

// #3203: the in-board Needs reassignment cue, board admins only.

vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: { role: 'group', tabIndex: 0 }, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))
vi.mock('../api/client', () => ({ default: { get: vi.fn(), post: vi.fn() } }))

const gone = { id: 9, username: 'gone', display_name: 'Gone Person', avatar_url: '' }

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 7, uid: 'carduid00007', column: 10, swimlane: 20, title: 'Mobile nav',
    description: '', priority: 'low', assignee: null, labels: [],
    due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'alice', display_name: 'Alice', avatar_url: '' },
    created_at: '2026-10-03T00:00:00Z', updated_at: '2026-10-03T00:00:00Z',
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: false, archived_at: null, version: 1, custom_field_values: [], blocker_count: 0,
    external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  } as Card
}

const flagged = makeCard({ id: 7, title: 'Mobile nav', assignee: gone })
const fine = makeCard({ id: 8, title: 'Search box', assignee: { id: 2, username: 'bo', display_name: 'Bo', avatar_url: '' } })
const board = {
  id: 1, name: 'B', cards: [flagged, fine], labels: [], custom_field_definitions: [], swimlanes: [], columns: [],
  members: [{ id: 1, user: { id: 2, username: 'bo', display_name: 'Bo', avatar_url: '' }, role: 'member', is_moderator: false, joined_at: '' }],
} as unknown as BoardFull
const cue: ReadonlyMap<number, NeedsReassignmentReason> = new Map([[7, 'no_access']])
const withCue = (map: ReadonlyMap<number, NeedsReassignmentReason> | null) => ({ children }: { children: ReactNode }) => (
  <NeedsReassignmentContext.Provider value={map}>{children}</NeedsReassignmentContext.Provider>
)
const get = client.get as unknown as ReturnType<typeof vi.fn>

describe('card cue', () => {
  it('is part of the card name, with the reason, for a board admin', () => {
    const { container } = render(<CardItem card={flagged} onClick={() => {}} />, { wrapper: withCue(cue) })
    const face = container.querySelector('[data-card-id="7"]') as HTMLElement
    const body = document.getElementById(face.getAttribute('aria-labelledby') as string) as HTMLElement
    expect(body.textContent).toContain('Mobile nav, needs reassignment, assignee no longer has access to this board')
    const chip = screen.getByTestId('card-needs-reassignment')
    expect(chip).toHaveTextContent('Needs reassignment')
    expect(chip).toHaveAttribute('aria-hidden', 'true')
    expect(chip.getAttribute('title')).toContain('no longer has access')
  })

  it('uses the short word on a one-row (compact) face, full words stay in the name', () => {
    render(<CardItem card={flagged} compact />, { wrapper: withCue(cue) })
    // #3317: the Compact chip is "⇄ Reassign", falling back to ⇄ (`card-reassign-short-form`) when the row is short.
    expect(screen.getByTestId('card-needs-reassignment')).toHaveTextContent(/^⇄ Reassign$/)
    expect(screen.getByTestId('card-needs-reassignment')).toHaveAttribute('data-reason', 'no_access')
    expect(screen.getByTestId('card-reassign-short-form')).toHaveTextContent(/^⇄$/)
    expect(document.body.textContent).toContain('needs reassignment: assignee no longer has access')
  })

  it('names the view-only reason', () => {
    render(<CardItem card={flagged} />, { wrapper: withCue(new Map([[7, 'view_only']])) })
    expect(screen.getByTestId('card-needs-reassignment')).toHaveAttribute('data-reason', 'view_only')
    expect(needsReassignmentReasonText('view_only')).toBe('assignee can only view this board')
  })

  it('is absent without the admin map, on an unflagged card and on the drag overlay', () => {
    const { rerender } = render(<CardItem card={flagged} />, { wrapper: withCue(null) })
    expect(screen.queryByTestId('card-needs-reassignment')).toBeNull()
    expect(document.body.textContent).not.toContain('needs reassignment')
    rerender(<CardItem card={fine} />)
    expect(screen.queryByTestId('card-needs-reassignment')).toBeNull()
  })

  it('is absent on an unflagged card and the drag overlay even for an admin', () => {
    render(<><CardItem card={fine} /><CardItem card={flagged} overlay /></>, { wrapper: withCue(cue) })
    expect(screen.queryByTestId('card-needs-reassignment')).toBeNull()
  })
})

describe('Assignee filter value', () => {
  const filters = { ...EMPTY_FILTER, assigneeIds: [NEEDS_REASSIGNMENT_ASSIGNEE] }

  it('matches the flagged cards for a board admin', () => {
    expect(filterCards(board.cards, filters, null, undefined, undefined, undefined, undefined, undefined, undefined, undefined, cue)).toEqual([7])
    // Alongside another value (OR within the dimension).
    expect(filterCards(board.cards, { ...filters, assigneeIds: [NEEDS_REASSIGNMENT_ASSIGNEE, 2] }, null, undefined, undefined, undefined, undefined, undefined, undefined, undefined, cue).sort()).toEqual([7, 8])
  })

  it('is ignored without the admin map, so a shared link never empties the board', () => {
    expect(filterCards(board.cards, filters).sort()).toEqual([7, 8])
    expect(filterCards(board.cards, { ...filters, assigneeIds: [NEEDS_REASSIGNMENT_ASSIGNEE, 2] }).sort()).toEqual([8])
  })

  it('is offered with the server count to a board admin only', () => {
    const onChange = vi.fn()
    const { unmount } = render(<FilterRowEditor board={board} rowId="assignee" filters={EMPTY_FILTER} onChange={onChange} idPrefix="t" />, { wrapper: withCue(cue) })
    const option = screen.getByRole('checkbox', { name: /Needs reassignment/ })
    expect(option.closest('label')?.textContent ?? option.parentElement?.textContent).toContain('1')
    act(() => option.click())
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ assigneeIds: [NEEDS_REASSIGNMENT_ASSIGNEE] }))
    unmount()
    render(<FilterRowEditor board={board} rowId="assignee" filters={EMPTY_FILTER} onChange={vi.fn()} idPrefix="t" />, { wrapper: withCue(null) })
    expect(screen.queryByRole('checkbox', { name: /Needs reassignment/ })).toBeNull()
  })

  it('has a dismissible chip and stays out of the matrix request', () => {
    const onChange = vi.fn()
    const chips = buildFilterChips(board, filters, onChange, 'MM/DD/YYYY')
    const chip = chips.find((c) => c.key === `assignee:${NEEDS_REASSIGNMENT_ASSIGNEE}`)
    expect(chip?.label).toBe('Needs reassignment')
    chip?.onDismiss()
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ assigneeIds: [] }))
    expect(withoutNeedsReassignment([NEEDS_REASSIGNMENT_ASSIGNEE, -1, 3])).toEqual([-1, 3])
    const ids = [1, 2]
    expect(withoutNeedsReassignment(ids)).toBe(ids)
  })
})

describe('useBoardNeedsReassignment', () => {
  beforeEach(() => { vi.useFakeTimers(); get.mockReset() })
  afterEach(() => { vi.useRealTimers() })

  it('never calls the endpoint for a reader who is not a board admin', async () => {
    const { result } = renderHook(() => useBoardNeedsReassignment(board, false))
    await act(async () => { await vi.runAllTimersAsync() })
    expect(get).not.toHaveBeenCalled()
    expect(result.current).toBeNull()
  })

  it('reads the board once, then again after an assignee change settles', async () => {
    get.mockResolvedValue({ data: { board: 1, count: 1, cards: [{ card_id: 7, reason: 'no_access' }] } })
    const { result, rerender } = renderHook(({ b }) => useBoardNeedsReassignment(b, true), { initialProps: { b: board } })
    await act(async () => { await vi.runAllTimersAsync() })
    expect(get).toHaveBeenCalledWith('/api/v1/boards/1/needs-reassignment/')
    expect(result.current?.get(7)).toBe('no_access')
    // A re-render with the same cards does not re-read.
    rerender({ b: { ...board } as BoardFull })
    // Nor does a reorder, or a new unassigned card.
    rerender({ b: { ...board, cards: [fine, flagged, makeCard({ id: 99 })] } as BoardFull })
    await act(async () => { await vi.runAllTimersAsync() })
    expect(get).toHaveBeenCalledTimes(1)
    get.mockResolvedValue({ data: { board: 1, count: 0, cards: [] } })
    rerender({ b: { ...board, cards: [{ ...flagged, assignee: fine.assignee }, fine] } as BoardFull })
    await act(async () => { await vi.advanceTimersByTimeAsync(NEEDS_REASSIGNMENT_REFRESH_MS - 1) })
    expect(get).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    expect(get).toHaveBeenCalledTimes(2)
    expect(result.current?.size).toBe(0)
  })

  it('does not read again when only the member order changes', async () => {
    get.mockResolvedValue({ data: { board: 1, count: 0, cards: [] } })
    const second = { ...board.members![0], id: 2, user: gone }
    const two = { ...board, members: [board.members![0], second] } as BoardFull
    const { rerender } = renderHook(({ b }) => useBoardNeedsReassignment(b, true), { initialProps: { b: two } })
    await act(async () => { await vi.runAllTimersAsync() })
    rerender({ b: { ...two, members: [second, two.members![0]] } as BoardFull })
    await act(async () => { await vi.runAllTimersAsync() })
    expect(get).toHaveBeenCalledTimes(1)
  })

  it('shows no cue when the read is refused, and drops it when the reader stops being an admin', async () => {
    get.mockRejectedValueOnce(Object.assign(new Error('403'), { response: { status: 403 } }))
    const { result, rerender } = renderHook(({ on }) => useBoardNeedsReassignment(board, on), { initialProps: { on: true } })
    await act(async () => { await vi.runAllTimersAsync() })
    expect(result.current).toBeNull()
    get.mockResolvedValue({ data: { board: 1, count: 1, cards: [{ card_id: 7, reason: 'view_only' }] } })
    rerender({ on: false })
    rerender({ on: true })
    await act(async () => { await vi.runAllTimersAsync() })
    expect(result.current?.get(7)).toBe('view_only')
    rerender({ on: false })
    expect(result.current).toBeNull()
  })

  it('keeps the last map when a refresh fails transiently, and clears it on 403 or 404', async () => {
    get.mockResolvedValue({ data: { board: 1, count: 1, cards: [{ card_id: 7, reason: 'no_access' }] } })
    const { result, rerender } = renderHook(({ b }) => useBoardNeedsReassignment(b, true), { initialProps: { b: board } })
    await act(async () => { await vi.runAllTimersAsync() })
    expect(result.current?.get(7)).toBe('no_access')
    const change = (n: number) => ({ ...board, cards: [{ ...flagged, assignee: { ...fine.assignee!, id: 500 + n } }, fine] }) as BoardFull
    get.mockRejectedValueOnce(Object.assign(new Error('503'), { response: { status: 503 } }))
    rerender({ b: change(1) })
    await act(async () => { await vi.advanceTimersByTimeAsync(NEEDS_REASSIGNMENT_REFRESH_MS) })
    expect(get).toHaveBeenCalledTimes(2)
    expect(result.current?.get(7)).toBe('no_access')
    get.mockRejectedValueOnce(new Error('network'))
    rerender({ b: change(2) })
    await act(async () => { await vi.advanceTimersByTimeAsync(NEEDS_REASSIGNMENT_REFRESH_MS) })
    expect(result.current?.get(7)).toBe('no_access')
    for (const [i, status] of [403, 404].entries()) {
      get.mockResolvedValue({ data: { board: 1, count: 1, cards: [{ card_id: 7, reason: 'no_access' }] } })
      rerender({ b: change(10 + i * 2) })
      await act(async () => { await vi.advanceTimersByTimeAsync(NEEDS_REASSIGNMENT_REFRESH_MS) })
      expect(result.current?.get(7)).toBe('no_access')
      get.mockRejectedValueOnce(Object.assign(new Error(String(status)), { response: { status } }))
      rerender({ b: change(11 + i * 2) })
      await act(async () => { await vi.advanceTimersByTimeAsync(NEEDS_REASSIGNMENT_REFRESH_MS) })
      expect(result.current).toBeNull()
    }
  })

  it('getBoardNeedsReassignment returns the body', async () => {
    get.mockResolvedValue({ data: { board: 3, count: 0, cards: [] } })
    await expect(getBoardNeedsReassignment(3)).resolves.toEqual({ board: 3, count: 0, cards: [] })
  })
})
