import { describe, it, expect, vi, beforeEach } from 'vitest'
import { deleteLaneView, getLaneOrderSummary, getLaneView, markLaneViewSeen, saveLaneView } from '../api/boards'
import client from '../api/client'
import type { LaneOrderSummary, LaneViewState, LaneViewWrite } from '../types'

vi.mock('../api/client', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}))

const URL = '/api/v1/boards/5/lane-view/'
const STATE: LaneViewState = {
  view: {
    is_active: true, kind: 'sort', lane_ids: [3, 1],
    sort: { key: 'f:8', reverse: false, then_by: null, empty_first: false, pins: [], label: 'Region', then_by_label: null },
  },
  board_order_change: { changed_by: null },
}

describe('My view API (#2705)', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('reads the view', async () => {
    vi.mocked(client.get).mockResolvedValue({ data: STATE })
    expect(await getLaneView(5)).toEqual(STATE)
    expect(client.get).toHaveBeenCalledWith(URL)
  })

  it('saves with PUT, sending both halves, and returns the new state', async () => {
    vi.mocked(client.put).mockResolvedValue({ data: STATE })
    const body: LaneViewWrite = {
      is_active: true, kind: 'sort', lane_ids: [3, 1],
      sort: { key: 'f:8', reverse: false, then_by: null, empty_first: false, pins: [] },
    }
    expect(await saveLaneView(5, body)).toEqual(STATE)
    expect(client.put).toHaveBeenCalledWith(URL, body)
  })

  it('deletes the view', async () => {
    vi.mocked(client.delete).mockResolvedValue({ status: 204 })
    expect(await deleteLaneView(5)).toBeUndefined()
    expect(client.delete).toHaveBeenCalledWith(URL)
  })

  it('marks lanes and the board order as seen', async () => {
    vi.mocked(client.post).mockResolvedValue({ status: 204 })
    expect(await markLaneViewSeen(5, { lanes: [9], board_order: true })).toBeUndefined()
    expect(client.post).toHaveBeenCalledWith(`${URL}seen/`, { lanes: [9], board_order: true })
  })

  it('reads the admin summary', async () => {
    const summary: LaneOrderSummary = { last_changed_by: 'Maya R.', last_changed_at: '2026-12-20T10:00:00Z', member_count: 14, own_order_count: 3 }
    vi.mocked(client.get).mockResolvedValue({ data: summary })
    expect(await getLaneOrderSummary(5)).toEqual(summary)
    expect(client.get).toHaveBeenCalledWith('/api/v1/boards/5/lane-order-summary/')
  })
})
