import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../api/client', () => ({ default: { get: vi.fn(), post: vi.fn() } }))

import client from '../api/client'
import { bulkAssignNeedsReassignment, listNeedsReassignment } from '../api/reassignment'

const get = vi.mocked(client.get)
const post = vi.mocked(client.post)

// #3033 — the Needs reassignment queue client.
describe('api/reassignment (#3033)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    get.mockResolvedValue({ data: { count: 0, offset: 0, page_size: 50, results: [], boards: [] } })
    post.mockResolvedValue({ data: { results: [{ card_id: 1, status: 'assigned', code: null }] } })
  })

  it('asks for the first page by default and sends only the filters that are set', async () => {
    await listNeedsReassignment()
    expect(get).toHaveBeenLastCalledWith('/api/v1/needs-reassignment/', { params: { offset: 0, page_size: 50 } })
    await listNeedsReassignment({ board: 7, group: null, offset: 0 })
    expect(get).toHaveBeenLastCalledWith('/api/v1/needs-reassignment/', { params: { board: 7, offset: 0, page_size: 50 } })
    const data = await listNeedsReassignment({ board: null, group: 4, offset: 100 })
    expect(get).toHaveBeenLastCalledWith('/api/v1/needs-reassignment/', { params: { group: 4, offset: 100, page_size: 50 } })
    expect(data.page_size).toBe(50)
  })

  it('posts the card ids and the assignee (null unassigns) and returns the per-card results', async () => {
    expect(await bulkAssignNeedsReassignment([1, 2], null)).toEqual([{ card_id: 1, status: 'assigned', code: null }])
    expect(post).toHaveBeenCalledWith('/api/v1/needs-reassignment/assign/', { card_ids: [1, 2], assignee_id: null })
  })
})
