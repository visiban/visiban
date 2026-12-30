import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useBoard } from '../hooks/useBoard'
import { useFirstOpenReplay } from '../hooks/useFirstOpenReplay'
import type { BoardEvent } from '../hooks/useBoardSocket'
import type { BoardFull, Card, Column, Swimlane } from '../types'

/**
 * The first-open replay over a real board state (#3339): a card whose column or swimlane was deleted while `/full/`
 * was being read must not come back, because the replayed delete finds nothing on the board to take it with.
 */
vi.mock('react-router-dom', () => ({ useParams: () => ({ id: '1' }), useNavigate: () => vi.fn() }))
const api = vi.hoisted(() => ({ getBoardFull: vi.fn(), getBoardEvents: vi.fn() }))
vi.mock('../api/boards', () => ({ ...api, patchBoard: vi.fn(), reorderColumns: vi.fn(), reorderSwimlanes: vi.fn(), deleteSwimlane: vi.fn(), deleteColumn: vi.fn() }))
vi.mock('../api/cards', () => ({ moveCard: vi.fn(), getArchivedCards: vi.fn(async () => ({ count: 0, results: [] })) }))

const col = (id: number) => ({ id, uid: `col${id}`, name: `Col ${id}`, position: id }) as Column
const lane = (id: number) => ({ id, uid: `lane${id}`, name: `Lane ${id}`, position: id, limit_column_ids: null }) as Swimlane
const card = (id: number, over: Partial<Card> = {}) => ({ id, uid: `crd${id}`, title: `Card ${id}`, column: 10, swimlane: 20, version: 1, position: 0, labels: [], ...over }) as Card
const snapshot = () => ({
  id: 1, uid: 'board1', columns: [col(10)], swimlanes: [lane(20)], cards: [card(1)], labels: [], members: [],
  custom_field_definitions: [], swimlane_custom_field_definitions: [], current_user_role: 'admin', event_cursor: 7,
}) as unknown as BoardFull

let nextId = 7
const row = (event: string, data: object) => ({ id: (nextId += 1), event, data, actor_id: null, actor: null, created_at: '', redacted_at: null })
const created = (over: Partial<Card>) => row('card.created', card(2, over))
const COLUMN_GONE = () => row('column.deleted', { column_uid: 'col11' })
const LANE_GONE = () => row('swimlane.deleted', { swimlane_uid: 'lane21' })

function useOpenBoard() {
  const board = useBoard()
  const apply = ({ event, data }: BoardEvent) => {
    if (event === 'card.created') board.addCard(data as unknown as Card)
    if (event === 'card.moved') board.updateCard((data as { card: Card }).card)
    if (event === 'column.created') board.addColumn(data as unknown as Column)
    if (event === 'swimlane.created') board.addSwimlane(data as unknown as Swimlane)
    if (event === 'column.deleted') board.evictColumn((data as { column_uid: string }).column_uid)
    if (event === 'swimlane.deleted') board.evictSwimlane((data as { swimlane_uid: string }).swimlane_uid)
  }
  const replay = useFirstOpenReplay({ boardId: 1, apply, resync: board.silentReload, onReplayed: board.dropCardsWithoutPlace })
  return { ...board, ...replay }
}

/** Opens the board on `snapshot()` and replays `rows` over it; `held` arrive on the socket during the read. */
async function open(rows: ReturnType<typeof row>[], held: BoardEvent[] = []) {
  let answer!: (page: object) => void
  api.getBoardFull.mockResolvedValue(snapshot())
  api.getBoardEvents.mockReturnValue(new Promise((resolve) => { answer = resolve }))
  const { result } = renderHook(useOpenBoard)
  await waitFor(() => expect(result.current.board).not.toBeNull())
  act(() => { void result.current.start(7) })
  act(() => { held.forEach((event) => result.current.onEvent(event)) })
  await act(async () => { answer({ results: rows, next_cursor: null, held_back: false }) })
  return () => result.current.board!.cards.map((c) => c.id)
}

beforeEach(() => { nextId = 7 })
afterEach(() => { vi.clearAllMocks() })

describe('first-open replay and a deleted column or swimlane (#3339)', () => {
  it.each([
    ['column', () => [created({ column: 11 }), COLUMN_GONE()]],
    ['swimlane', () => [created({ swimlane: 21 }), LANE_GONE()]],
    ['column, moved into', () => [created({}), row('card.moved', { card: card(2, { column: 11, version: 2 }) }), COLUMN_GONE()]],
    ['column created and deleted meanwhile', () => [row('column.created', col(11)), created({ column: 11 }), COLUMN_GONE()]],
  ])('does not add back a card of a deleted %s', async (_, rows) => {
    expect((await open(rows()))()).toEqual([1])
  })

  it('nor one whose delete came on the socket while the replay was read', async () => {
    const rows = [created({ column: 11 })]
    const cards = await open(rows, [{ event: 'column.deleted', data: { column_uid: 'col11' }, event_id: 9 }])
    expect(cards()).toEqual([1])
  })

  it.each([
    ['a column that is there', () => [created({})]],
    ['a column created before it', () => [row('column.created', col(11)), created({ column: 11 })]],
    ['a column created after it in the same replay', () => [created({ column: 11 }), row('column.created', col(11))]],
    ['a swimlane created after it in the same replay', () => [created({ swimlane: 21 }), row('swimlane.created', lane(21))]],
  ])('keeps a card in %s', async (_, rows) => {
    expect((await open(rows()))()).toEqual([1, 2])
  })
})
