import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../api/client', () => ({
  default: {
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(),
  },
}))

import client from '../api/client'
import {
  createCard, updateCard, deleteCard, moveCard,
  getCardStageHistory, getCardComments, addCardComment, deleteComment,
  getCardActivities, getCardAttachments, uploadCardAttachment,
  deleteCardAttachment, getChecklist, addChecklistItem,
  updateChecklistItem, deleteChecklistItem,
  archiveCard, unarchiveCard, getArchivedCards,
  blockCard, setBlockUntil, unblockCard, getCardBlocks, setNeeded, getCardParentState,
  getCardRelations, addCardRelation, deleteCardRelation, searchCards, getCardTimeline, getCardStatus,
  updateCardAttachment, getCardReferences, addCardReference, updateCardReference, deleteCardReference,
} from '../api/cards'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test mock client cast; the real client type is broader than any single test needs
const mockClient = client as any

describe('cards API', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('setNeeded posts under /api/v1 (#2371)', async () => {
    const body = { needed_at_column: 7, planned: true, planned_released_at: null }
    mockClient.post.mockResolvedValue({ data: body })
    const result = await setNeeded(5, 9, 7)
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/cards/9/needed/', { needed_at_column: 7 })
    expect(result).toEqual(body)
  })

  it('getCardParentState carries the parent and every planned field the read sent, the reason included (#2371)', async () => {
    const state = {
      parent: { hidden: true }, planned: false, needed_now: true, needed_at_column: null,
      needed_at_column_name: null, planned_released_at: '2026-11-22T10:00:00Z', needed_now_reason: 'parent',
    }
    mockClient.get.mockResolvedValue({ data: { id: 9, title: 'x', ...state } })
    expect(await getCardParentState(5, 9)).toEqual(state)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/cards/9/')
    mockClient.get.mockResolvedValue({ data: { id: 9, title: 'x' } })
    expect(await getCardParentState(5, 9)).toEqual({ parent: null })
  })

  it('setNeeded sends null for Now (#2371)', async () => {
    mockClient.post.mockResolvedValue({ data: { needed_at_column: null, planned: false, planned_released_at: null } })
    await setNeeded(5, 9, null)
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/cards/9/needed/', { needed_at_column: null })
  })

  it('createCard posts to correct URL', async () => {
    const card = { id: 1, title: 'New' }
    mockClient.post.mockResolvedValue({ data: card })
    const result = await createCard(5, { column: 1, swimlane: 2, title: 'New' })
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/cards/', { column: 1, swimlane: 2, title: 'New' })
    expect(result).toEqual(card)
  })

  it('updateCard patches card', async () => {
    const card = { id: 1, title: 'Updated' }
    mockClient.patch.mockResolvedValue({ data: card })
    const result = await updateCard(5, 1, { title: 'Updated' })
    expect(mockClient.patch).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/', { title: 'Updated' })
    expect(result).toEqual(card)
  })

  it('updateCard past a limit sends force, and the reason when there is one (#3663)', async () => {
    mockClient.patch.mockResolvedValue({ data: { id: 1 } })
    await updateCard(5, 1, { weight: 3 }, {})
    expect(mockClient.patch).toHaveBeenLastCalledWith('/api/v1/boards/5/cards/1/?force=true', { weight: 3 })
    await updateCard(5, 2, { weight: 3 }, { reason: 'Rush' })
    expect(mockClient.patch).toHaveBeenLastCalledWith('/api/v1/boards/5/cards/2/?force=true', { weight: 3, override_reason: 'Rush' })
  })

  it('deleteCard sends delete request', async () => {
    mockClient.delete.mockResolvedValue({})
    await deleteCard(5, 1)
    expect(mockClient.delete).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/')
  })

  it('moveCard posts move data', async () => {
    const response = { card: { id: 1 }, movement: { id: 10 } }
    mockClient.post.mockResolvedValue({ data: response })
    const result = await moveCard(5, 1, { column_id: 2, swimlane_id: 3, position: 0 })
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/move/', { column_id: 2, swimlane_id: 3, position: 0 })
    expect(result).toEqual(response)
  })

  it('getCardStageHistory fetches the stays per stage (#1388)', async () => {
    const history = { segments: [], blocked_spans: [] }
    mockClient.get.mockResolvedValue({ data: history })
    const result = await getCardStageHistory(5, 1)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/stage-history/')
    expect(result).toEqual(history)
  })

  it('getCardComments fetches comments', async () => {
    mockClient.get.mockResolvedValue({ data: [] })
    const result = await getCardComments(5, 1)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/comments/')
    expect(result).toEqual([])
  })

  it('addCardComment posts comment', async () => {
    const comment = { id: 1, body: 'Hello' }
    mockClient.post.mockResolvedValue({ data: comment })
    const result = await addCardComment(5, 1, 'Hello')
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/comments/', { body: 'Hello' })
    expect(result).toEqual(comment)
  })

  describe("deleteComment", () => {
    it("calls DELETE on the comment endpoint", async () => {
      mockClient.delete.mockResolvedValueOnce({ data: undefined });
      await deleteComment(1, 2, 99);
      expect(mockClient.delete).toHaveBeenCalledWith("/api/v1/boards/1/cards/2/comments/99/");
    });
  })

  it('getCardActivities fetches activities', async () => {
    mockClient.get.mockResolvedValue({ data: [] })
    const result = await getCardActivities(5, 1)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/activities/')
    expect(result).toEqual([])
  })

  it('getCardAttachments fetches attachments', async () => {
    mockClient.get.mockResolvedValue({ data: [] })
    const result = await getCardAttachments(5, 1)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/attachments/')
    expect(result).toEqual([])
  })

  it('uploadCardAttachment posts FormData', async () => {
    const attachment = { id: 1, filename: 'test.png' }
    mockClient.post.mockResolvedValue({ data: attachment })
    const file = new File(['content'], 'test.png', { type: 'image/png' })
    const result = await uploadCardAttachment(5, 1, file)
    expect(mockClient.post).toHaveBeenCalled()
    const callArgs = mockClient.post.mock.calls[0]
    expect(callArgs[0]).toBe('/api/v1/boards/5/cards/1/attachments/')
    expect(callArgs[1]).toBeInstanceOf(FormData)
    expect(result).toEqual(attachment)
  })

  it('deleteCardAttachment sends delete', async () => {
    mockClient.delete.mockResolvedValue({})
    await deleteCardAttachment(5, 1, 10)
    expect(mockClient.delete).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/attachments/10/')
  })

  it('getChecklist fetches checklist items', async () => {
    mockClient.get.mockResolvedValue({ data: [] })
    const result = await getChecklist(5, 1)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/checklist/')
    expect(result).toEqual([])
  })

  it('addChecklistItem posts item', async () => {
    const item = { id: 1, text: 'Do this' }
    mockClient.post.mockResolvedValue({ data: item })
    const result = await addChecklistItem(5, 1, 'Do this')
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/checklist/', { text: 'Do this' })
    expect(result).toEqual(item)
  })

  it('updateChecklistItem patches item', async () => {
    const item = { id: 1, text: 'Done', is_checked: true }
    mockClient.patch.mockResolvedValue({ data: item })
    const result = await updateChecklistItem(5, 1, 1, { is_checked: true })
    expect(mockClient.patch).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/checklist/1/', { is_checked: true })
    expect(result).toEqual(item)
  })

  it('deleteChecklistItem deletes item', async () => {
    mockClient.delete.mockResolvedValue({})
    await deleteChecklistItem(5, 1, 1)
    expect(mockClient.delete).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/checklist/1/')
  })

  describe('archiveCard', () => {
    it('posts to archive endpoint and returns card', async () => {
      const card = { id: 1, title: 'Archived', archived_at: '2024-01-01T00:00:00Z' }
      mockClient.post.mockResolvedValue({ data: card })
      const result = await archiveCard(5, 1)
      expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/archive/')
      expect(result).toEqual(card)
    })
  })

  // #1149
  describe('blockCard / unblockCard / getCardBlocks', () => {
    it('posts the reason to the block endpoint', async () => {
      const card = { id: 1, blocked_reason: 'Vendor' }
      mockClient.post.mockResolvedValue({ data: card })
      expect(await blockCard(5, 1, 'Vendor')).toEqual(card)
      expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/block/', { reason: 'Vendor' })
    })

    it('posts a waiting date only when there is one, and puts a changed or cleared date (#1842)', async () => {
      mockClient.post.mockResolvedValue({ data: { id: 1 } })
      await blockCard(5, 1, 'Vendor', null, '2026-11-03')
      expect(mockClient.post).toHaveBeenLastCalledWith('/api/v1/boards/5/cards/1/block/', { reason: 'Vendor', until: '2026-11-03' })
      mockClient.put.mockResolvedValue({ data: { id: 1 } })
      expect(await setBlockUntil(5, 1, null, 'No date')).toEqual({ id: 1 })
      expect(mockClient.put).toHaveBeenLastCalledWith('/api/v1/boards/5/cards/1/block/until/', { until: null, reason: 'No date' })
    })

    it('posts the resolution (default empty) to the unblock endpoint', async () => {
      mockClient.post.mockResolvedValue({ data: { id: 1 } })
      await unblockCard(5, 1, 'Fixed')
      expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/unblock/', { resolution: 'Fixed' })
      await unblockCard(5, 1)
      expect(mockClient.post).toHaveBeenLastCalledWith('/api/v1/boards/5/cards/1/unblock/', { resolution: '' })
    })

    it('gets the block history', async () => {
      mockClient.get.mockResolvedValue({ data: [{ id: 3 }] })
      expect(await getCardBlocks(5, 1)).toEqual([{ id: 3 }])
      expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/blocks/')
    })
  })

  describe('unarchiveCard', () => {
    it('posts to unarchive endpoint and returns card', async () => {
      const card = { id: 1, title: 'Restored', archived_at: null }
      mockClient.post.mockResolvedValue({ data: card })
      const result = await unarchiveCard(5, 1)
      expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/cards/1/unarchive/')
      expect(result).toEqual(card)
    })

    it('sends force, and the reason when there is one, past a limit (#3663)', async () => {
      mockClient.post.mockResolvedValue({ data: { id: 1 } })
      await unarchiveCard(5, 1, {})
      expect(mockClient.post).toHaveBeenLastCalledWith('/api/v1/boards/5/cards/1/unarchive/?force=true', {})
      await unarchiveCard(5, 1, { reason: 'Back on' })
      expect(mockClient.post).toHaveBeenLastCalledWith('/api/v1/boards/5/cards/1/unarchive/?force=true', { override_reason: 'Back on' })
    })
  })

  describe('getArchivedCards', () => {
    it('fetches from archived endpoint and returns paginated page', async () => {
      const page = { count: 1, offset: 0, page_size: 50, results: [{ id: 1, title: 'Old card' }] }
      mockClient.get.mockResolvedValue({ data: page })
      const result = await getArchivedCards(5)
      expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/cards/archived/', { params: { offset: 0 } })
      expect(result).toEqual(page)
    })

    it('passes offset param when specified', async () => {
      const page = { count: 75, offset: 50, page_size: 50, results: [] }
      mockClient.get.mockResolvedValue({ data: page })
      await getArchivedCards(5, 50)
      expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/cards/archived/', { params: { offset: 50 } })
    })
  })
})

describe('cards API — parent link, child side (#1104)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reads a card and its per-reader parent', async () => {
    const { getCard, getCardParent } = await import('../api/cards')
    mockClient.get.mockResolvedValue({ data: { id: 5, parent: { hidden: true } } })
    expect(await getCard(3, 5)).toEqual({ id: 5, parent: { hidden: true } })
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/3/cards/5/')
    expect(await getCardParent(3, 5)).toEqual({ hidden: true })
    mockClient.get.mockResolvedValue({ data: { id: 5 } })
    expect(await getCardParent(3, 5)).toBeNull()
  })

  it('links and unlinks a parent', async () => {
    const { linkCardParent, unlinkCardParent } = await import('../api/cards')
    mockClient.post.mockResolvedValue({ data: { parent_id: 9, child_id: 5 } })
    expect(await linkCardParent(3, 5, 9)).toEqual({ parent_id: 9, child_id: 5 })
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/3/cards/5/parent/', { parent_id: 9 })
    mockClient.delete.mockResolvedValue({})
    await unlinkCardParent(3, 5)
    expect(mockClient.delete).toHaveBeenCalledWith('/api/v1/boards/3/cards/5/parent/')
  })

  it('reads parent boards and candidates', async () => {
    const { getParentBoards, getParentCandidates } = await import('../api/cards')
    mockClient.get.mockResolvedValue({ data: { results: [{ id: 12, name: 'Pipeline' }] } })
    expect(await getParentBoards(3)).toEqual([{ id: 12, name: 'Pipeline' }])
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/3/parent-boards/')
    mockClient.get.mockResolvedValue({ data: { results: [] } })
    const signal = new AbortController().signal
    expect(await getParentCandidates(3, 5, 12, 'Ini', signal)).toEqual([])
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/3/cards/5/parent-candidates/', { params: { board: 12, search: 'Ini' }, signal })
  })
})

// #1759: request shape for wrappers that were only ever mocked by component tests.
describe('cards API: relations, search, timeline, status (#1759)', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('getCardRelations GETs the card relations', async () => {
    mockClient.get.mockResolvedValue({ data: [{ id: 3 }] })
    await expect(getCardRelations(5, 9)).resolves.toEqual([{ id: 3 }])
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/cards/9/relations/')
  })

  it('addCardRelation POSTs to_card and direction', async () => {
    mockClient.post.mockResolvedValue({ data: { id: 3 } })
    await expect(addCardRelation(5, 9, 12, 'blocked_by')).resolves.toEqual({ id: 3 })
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/cards/9/relations/', {
      to_card: 12, direction: 'blocked_by',
    })
  })

  it('deleteCardRelation DELETEs by relation id under the card', async () => {
    mockClient.delete.mockResolvedValue({})
    await deleteCardRelation(5, 9, 3)
    expect(mockClient.delete).toHaveBeenCalledWith('/api/v1/boards/5/cards/9/relations/3/')
  })

  it('searchCards GETs the board card list with the search param and abort signal', async () => {
    const { signal } = new AbortController()
    mockClient.get.mockResolvedValue({ data: [{ id: 1 }] })
    await expect(searchCards(5, 'a & b', signal)).resolves.toEqual([{ id: 1 }])
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/cards/', { params: { search: 'a & b' }, signal })
  })

  it('getCardTimeline GETs the timeline with the query params and abort signal', async () => {
    const { signal } = new AbortController()
    const params = { limit: 20, offset: 40, event_types: 'move,comment', include_counts: true }
    const page = { count: 0, next: null, previous: null, results: [] }
    mockClient.get.mockResolvedValue({ data: page })
    await expect(getCardTimeline(5, 9, params, signal)).resolves.toEqual(page)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/cards/9/timeline/', { params, signal })
  })

  it('getCardStatus GETs the status route', async () => {
    mockClient.get.mockResolvedValue({ data: { archived: true } })
    await expect(getCardStatus(5, 9)).resolves.toEqual({ archived: true })
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/cards/9/status/')
  })

  it('uploadCardAttachment sends the optional details (#2890)', async () => {
    mockClient.post.mockResolvedValue({ data: {} })
    const file = new File(['x'], 'a.png', { type: 'image/png' })
    await uploadCardAttachment(5, 9, file, { title: 'T', description: 'D', source: 'paste' })
    const form = mockClient.post.mock.calls[0][1] as FormData
    expect([form.get('title'), form.get('description'), form.get('source')]).toEqual(['T', 'D', 'paste'])
  })

  it('updateCardAttachment PATCHes the file (#2890)', async () => {
    mockClient.patch.mockResolvedValue({ data: { id: 3 } })
    await expect(updateCardAttachment(5, 9, 3, { pinned: true })).resolves.toEqual({ id: 3 })
    expect(mockClient.patch).toHaveBeenCalledWith('/api/v1/boards/5/cards/9/attachments/3/', { pinned: true })
  })

  it('reads, adds, edits and removes references (#2890)', async () => {
    const base = '/api/v1/boards/5/cards/9/references/'
    mockClient.get.mockResolvedValue({ data: [] })
    mockClient.post.mockResolvedValue({ data: { id: 1 } })
    mockClient.patch.mockResolvedValue({ data: { id: 1 } })
    mockClient.delete.mockResolvedValue({})
    await expect(getCardReferences(5, 9)).resolves.toEqual([])
    await addCardReference(5, 9, { url: 'https://example.com/', title: 'T' })
    await updateCardReference(5, 9, 1, { title: 'U' })
    await deleteCardReference(5, 9, 1)
    expect(mockClient.get).toHaveBeenCalledWith(base)
    expect(mockClient.post).toHaveBeenCalledWith(base, { url: 'https://example.com/', title: 'T' })
    expect(mockClient.patch).toHaveBeenCalledWith(`${base}1/`, { title: 'U' })
    expect(mockClient.delete).toHaveBeenCalledWith(`${base}1/`)
  })

  it('getCardStatus resolves null instead of rejecting on an error', async () => {
    mockClient.get.mockRejectedValue(new Error('404'))
    await expect(getCardStatus(5, 9)).resolves.toBeNull()
  })
})
