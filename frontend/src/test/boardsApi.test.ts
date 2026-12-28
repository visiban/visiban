import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock the client module before any imports that use it
vi.mock('../api/client', () => {
  const mockClient = {
    get: vi.fn().mockResolvedValue({ data: {} }),
    post: vi.fn().mockResolvedValue({ data: {} }),
    put: vi.fn().mockResolvedValue({ data: {} }),
    patch: vi.fn().mockResolvedValue({ data: {} }),
    delete: vi.fn().mockResolvedValue({ data: {} }),
    defaults: { baseURL: 'http://localhost:8000' },
  }
  return { default: mockClient }
})

import client from '../api/client'
import {
  getColumns,
  recomputeBoardHealth,
  listBoardInviteLinks,
  listBoardInviteLinksPage,
  createBoardInviteLink,
  sendBoardInviteEmail,
  revokeBoardInviteLink,
  resolveBoardJoinToken,
  joinBoard,
  listAllBoards,
  createBoard,
  clearExampleCards,
  getBoard,
  getBoardFull,
  getCustomFieldDefinition,
  updateBoard,
  patchBoard,
  deleteBoard,
  moveBoardToGroup,
  importBoard,
  listSampleBoards,
  getSampleBoardFile,
  getSampleBundleFile,
  previewTrelloImport,
  confirmTrelloImport,
  exportBoardCsv,
  exportBoardJson,
  getBoardAnalytics,
  getBoardSummary,
  getBoardMovements,
  starBoard,
  unstarBoard,
  listStarredBoards,
  enableBoardSharing,
  disableBoardSharing,
  getPublicBoard,
  listBoardTemplates,
  createColumn,
  updateColumn,
  deleteColumn,
  reorderColumns,
  createSwimlane,
  updateSwimlane,
  deleteSwimlane,
  reorderSwimlanes,
  listLabels,
  createLabel,
  setBoardMember,
  removeBoardMember,
  listSwimlaneCustomFieldDefinitions,
  createSwimlaneCustomFieldDefinition,
  updateSwimlaneCustomFieldDefinition,
  deleteSwimlaneCustomFieldDefinition,
  reorderSwimlaneCustomFields,
  getStalenessChanges,
  getBoardExportHistory, startBoardPreview, getBoardPreviewHistory, listCustomFieldDefinitions, createCustomFieldDefinition, updateCustomFieldDefinition, deleteCustomFieldDefinition, reorderCustomFields, getChoiceUsage,
} from '../api/boards'
import { moveCard, createCard } from '../api/cards'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test mock client cast; the real client type is broader than any single test needs
const mockClient = client as any

describe('Board API wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('getStalenessChanges asks for the newest row only, by page_size (#2919)', async () => {
    mockClient.get.mockResolvedValue({ data: { count: 3, offset: 0, page_size: 1, results: [{ id: 9 }] } })
    expect(await getStalenessChanges(4)).toEqual([{ id: 9 }])
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/4/setting-changes/', { params: { group: 'staleness', page_size: 1 } })
  })

  it('listAllBoards walks every page (#2570)', async () => {
    mockClient.get
      .mockResolvedValueOnce({ data: { count: 3, results: [{ id: 1 }, { id: 2 }] } })
      .mockResolvedValueOnce({ data: { count: 3, results: [{ id: 3 }] } })
    expect(await listAllBoards()).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }])
    expect(mockClient.get.mock.calls).toEqual([
      ['/api/v1/boards/', { params: { offset: 0, page_size: 200 } }],
      ['/api/v1/boards/', { params: { offset: 2, page_size: 200 } }],
    ])
  })

  it('listAllBoards stops on an empty page even if count says more', async () => {
    mockClient.get.mockResolvedValue({ data: { count: 5, results: [] } })
    expect(await listAllBoards()).toEqual([])
    expect(mockClient.get).toHaveBeenCalledTimes(1)
  })

  it('getBoard calls GET /api/boards/:id/', async () => {
    mockClient.get.mockResolvedValue({ data: { id: 5, name: 'Test' } })
    const result = await getBoard(5)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/5/')
    expect(result).toEqual({ id: 5, name: 'Test' })
  })

  it('getBoardFull calls GET /api/boards/:id/full/', async () => {
    mockClient.get.mockResolvedValue({ data: { id: 3, columns: [] } })
    await getBoardFull(3)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/3/full/')
  })

  it('createBoard sends POST with data', async () => {
    const data = { name: 'New Board', description: 'Desc' }
    mockClient.post.mockResolvedValue({ data: { id: 10, ...data } })
    const result = await createBoard(data)
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/', data)
    expect(result.name).toBe('New Board')
  })

  it('createBoard passes example_cards, and clearExampleCards posts with no body (#970)', async () => {
    mockClient.post.mockResolvedValueOnce({ data: { id: 10 } })
    await createBoard({ name: 'New Board', example_cards: true })
    expect(mockClient.post).toHaveBeenLastCalledWith('/api/v1/boards/', { name: 'New Board', example_cards: true })
    const answer = { deleted_card_uids: ['a'], kept_card_uids: ['b'] }
    mockClient.post.mockResolvedValueOnce({ data: answer })
    await expect(clearExampleCards(10)).resolves.toEqual(answer)
    expect(mockClient.post).toHaveBeenLastCalledWith('/api/v1/boards/10/clear-example-cards/')
  })

  it('updateBoard sends PUT with partial data', async () => {
    mockClient.put.mockResolvedValue({ data: { id: 1, name: 'Updated' } })
    await updateBoard(1, { name: 'Updated' })
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/boards/1/', { name: 'Updated' })
  })

  it('recomputeBoardHealth POSTs health-recompute and returns the board and lanes (#2245)', async () => {
    mockClient.post.mockResolvedValueOnce({ data: { board: { id: 7 }, swimlanes: [] } })
    await expect(recomputeBoardHealth(7)).resolves.toEqual({ board: { id: 7 }, swimlanes: [] })
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/7/health-recompute/')
  })

  it('deleteBoard sends DELETE', async () => {
    await deleteBoard(7)
    expect(mockClient.delete).toHaveBeenCalledWith('/api/v1/boards/7/')
  })

  describe('patchBoard', () => {
    it('sends PATCH to /api/boards/:id/ with data', async () => {
      mockClient.patch.mockResolvedValue({ data: { id: 3, name: 'Patched' } })
      const result = await patchBoard(3, { name: 'Patched' })
      expect(mockClient.patch).toHaveBeenCalledWith('/api/v1/boards/3/', { name: 'Patched' })
      expect(result).toEqual({ id: 3, name: 'Patched' })
    })

    it('rejects when server returns an error', async () => {
      mockClient.patch.mockRejectedValueOnce(new Error('400 Bad Request'))
      await expect(patchBoard(3, { name: '' })).rejects.toThrow('400 Bad Request')
    })
  })

  describe('starBoard / unstarBoard / listStarredBoards', () => {
    it('starBoard sends POST to /api/boards/:id/star/', async () => {
      mockClient.post.mockResolvedValue({ data: { id: 5, is_starred: true } })
      const result = await starBoard(5)
      expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/star/')
      expect(result).toEqual({ id: 5, is_starred: true })
    })

    it('unstarBoard sends DELETE to /api/boards/:id/star/', async () => {
      mockClient.delete.mockResolvedValue({ data: { id: 5, is_starred: false } })
      const result = await unstarBoard(5)
      expect(mockClient.delete).toHaveBeenCalledWith('/api/v1/boards/5/star/')
      expect(result).toEqual({ id: 5, is_starred: false })
    })

    it('listStarredBoards walks every page of starred=true (#3362)', async () => {
      mockClient.get
        .mockResolvedValueOnce({ data: { count: 2, results: [{ id: 5 }] } })
        .mockResolvedValueOnce({ data: { count: 2, results: [{ id: 6 }] } })
      expect(await listStarredBoards()).toEqual([{ id: 5 }, { id: 6 }])
      expect(mockClient.get.mock.calls).toEqual([
        ['/api/v1/boards/', { params: { starred: 'true', offset: 0, page_size: 200 } }],
        ['/api/v1/boards/', { params: { starred: 'true', offset: 1, page_size: 200 } }],
      ])
    })
  })

  describe('enableBoardSharing / disableBoardSharing', () => {
    it('enableBoardSharing sends POST to /api/boards/:id/share/ with null TTL by default', async () => {
      const shareData = { share_token: 'tok123', share_url: 'https://example.com/share/tok123', share_token_expires_at: null }
      mockClient.post.mockResolvedValue({ data: shareData })
      const result = await enableBoardSharing(4)
      expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/4/share/', { expires_in_days: null })
      expect(result).toEqual(shareData)
    })

    it('enableBoardSharing forwards an explicit TTL choice (#804)', async () => {
      const shareData = {
        share_token: 'tok456',
        share_url: 'https://example.com/share/tok456',
        share_token_expires_at: '2026-05-01T00:00:00Z',
      }
      mockClient.post.mockResolvedValue({ data: shareData })
      const result = await enableBoardSharing(4, 7)
      expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/4/share/', { expires_in_days: 7 })
      expect(result).toEqual(shareData)
    })

    it('enableBoardSharing rejects when server returns an error', async () => {
      mockClient.post.mockRejectedValueOnce(new Error('403 Forbidden'))
      await expect(enableBoardSharing(4)).rejects.toThrow('403 Forbidden')
    })

    it('disableBoardSharing sends DELETE to /api/boards/:id/share/', async () => {
      mockClient.delete.mockResolvedValue({ data: {} })
      await disableBoardSharing(4)
      expect(mockClient.delete).toHaveBeenCalledWith('/api/v1/boards/4/share/')
    })

    it('disableBoardSharing rejects when server returns an error', async () => {
      mockClient.delete.mockRejectedValueOnce(new Error('404 Not Found'))
      await expect(disableBoardSharing(4)).rejects.toThrow('404 Not Found')
    })
  })

  describe('getBoardMovements', () => {
    it('sends GET to /api/boards/:id/movements/ with no params', async () => {
      const payload = { results: [], count: 0, offset: 0, page_size: 25 }
      mockClient.get.mockResolvedValue({ data: payload })
      const result = await getBoardMovements(2)
      expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/2/movements/', { params: {} })
      expect(result).toEqual(payload)
    })

    it('passes query params through to the endpoint', async () => {
      mockClient.get.mockResolvedValue({ data: { results: [], count: 0, offset: 0, page_size: 25 } })
      await getBoardMovements(2, { swimlane: '5', limit: '10' })
      expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/2/movements/', { params: { swimlane: '5', limit: '10' } })
    })
  })

  describe('getPublicBoard', () => {
    it('sends GET to /api/share/:token/', async () => {
      const boardPublic = { id: 1, name: 'Shared Board' }
      mockClient.get.mockResolvedValue({ data: boardPublic })
      const uuid = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
      const result = await getPublicBoard(uuid)
      expect(mockClient.get).toHaveBeenCalledWith(`/api/share/${uuid}/`)
      expect(result).toEqual(boardPublic)
    })

    it.each(['..', 'a/b', 'a%2F', ''])('rejects share token %j without calling the client', async (t) => {
      mockClient.get.mockClear()
      await expect(getPublicBoard(t)).rejects.toThrow('Invalid share token')
      expect(mockClient.get).not.toHaveBeenCalled()
    })
  })

  describe('listBoardTemplates', () => {
    it('sends GET to /api/boards/templates/', async () => {
      const templates = [{ id: 'kanban', name: 'Kanban' }]
      mockClient.get.mockResolvedValue({ data: templates })
      const result = await listBoardTemplates()
      expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/templates/')
      expect(result).toEqual(templates)
    })
  })

  describe('sample boards (#1452)', () => {
    it('lists samples from the samples endpoint and forwards the abort signal', async () => {
      const rows = [{ id: 'simple_kanban' }]
      mockClient.get.mockResolvedValue({ data: rows })
      const controller = new AbortController()
      await expect(listSampleBoards(controller.signal)).resolves.toBe(rows)
      expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/samples/', { signal: controller.signal })
    })

    it('fetches one sample as a blob, encoding the id', async () => {
      const blob = new Blob(['{}'])
      mockClient.get.mockResolvedValue({ data: blob })
      const controller = new AbortController()
      await expect(getSampleBoardFile('a b', controller.signal)).resolves.toBe(blob)
      expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/samples/a%20b/', {
        responseType: 'blob',
        signal: controller.signal,
      })
      await expect(getSampleBundleFile('a b', controller.signal)).resolves.toBe(blob)
      expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/boards/samples/a%20b/bundle/', {
        responseType: 'blob',
        signal: controller.signal,
      })
    })
  })

  describe('importBoard', () => {
    it('sends FormData with file', async () => {
      const file = new File(['{}'], 'board.json', { type: 'application/json' })
      mockClient.post.mockResolvedValue({ data: { id: 99 } })
      await importBoard(file)

      expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/import/', expect.any(FormData))
      const formData = mockClient.post.mock.calls[0][1] as FormData
      expect(formData.get('file')).toBe(file)
      expect(formData.get('name')).toBeNull()
      expect(formData.get('group_id')).toBeNull()
    })

    it('includes optional name in FormData', async () => {
      const file = new File(['{}'], 'board.json', { type: 'application/json' })
      mockClient.post.mockResolvedValue({ data: { id: 99 } })
      await importBoard(file, 'My Board')

      const formData = mockClient.post.mock.calls[0][1] as FormData
      expect(formData.get('name')).toBe('My Board')
    })

    it('includes optional groupId in FormData', async () => {
      const file = new File(['{}'], 'board.json', { type: 'application/json' })
      mockClient.post.mockResolvedValue({ data: { id: 99 } })
      await importBoard(file, 'Board', 42)

      const formData = mockClient.post.mock.calls[0][1] as FormData
      expect(formData.get('group_id')).toBe('42')
    })

    // #119: options travel as a JSON string, and only when something is off.
    it('omits options when every option is included', async () => {
      const file = new File(['{}'], 'board.json', { type: 'application/json' })
      mockClient.post.mockResolvedValue({ data: { id: 99 } })
      await importBoard(file, undefined, undefined, { labels: true, cards: true })

      const formData = mockClient.post.mock.calls[0][1] as FormData
      expect(formData.get('options')).toBeNull()
    })

    // #1452: the sample flow's date shift is a string, not a false flag.
    it('sends shift_dates_from even when every flag is included', async () => {
      const file = new File(['{}'], 'board.json', { type: 'application/json' })
      mockClient.post.mockResolvedValue({ data: { id: 99 } })
      await importBoard(file, undefined, undefined, { labels: true, shift_dates_from: '2026-03-15' })

      const formData = mockClient.post.mock.calls[0][1] as FormData
      expect(JSON.parse(formData.get('options') as string)).toEqual({ labels: true, shift_dates_from: '2026-03-15' })
    })

    // #1949: the opt-out and the target day are date-shift requests on their own.
    it.each([
      [{ shift_dates_to: '2026-06-01' }],
      [{ shift_dates: false }],
      [{ labels: true, cards: true, shift_dates_to: '2026-06-01' }],
      [{ shift_dates_from: '2026-03-15', shift_dates_to: '2026-06-01' }],
    ])('sends the date-shift options %j', async (options) => {
      const file = new File(['{}'], 'board.json', { type: 'application/json' })
      mockClient.post.mockResolvedValue({ data: { id: 99 } })
      await importBoard(file, undefined, undefined, options)

      const formData = mockClient.post.mock.calls[0][1] as FormData
      expect(JSON.parse(formData.get('options') as string)).toEqual(options)
    })

    it('sends non-default options as a JSON string', async () => {
      const file = new File(['{}'], 'board.json', { type: 'application/json' })
      mockClient.post.mockResolvedValue({ data: { id: 99 } })
      const options = { labels: true, cards: false, comments: false, checklist: false, history: false }
      await importBoard(file, undefined, undefined, options)

      const formData = mockClient.post.mock.calls[0][1] as FormData
      expect(JSON.parse(formData.get('options') as string)).toEqual(options)
    })
  })

  describe('Trello import', () => {
    it('previewTrelloImport posts the file with dry_run', async () => {
      const file = new File(['{}'], 'trello.json', { type: 'application/json' })
      mockClient.post.mockResolvedValue({ data: { source: 'trello' } })
      const onUploadProgress = vi.fn()
      await previewTrelloImport(file, { groupId: 7, onUploadProgress })

      const [url, body, config] = mockClient.post.mock.calls[0]
      expect(url).toBe('/api/v1/boards/import/trello/?dry_run=true')
      const formData = body as FormData
      expect(formData.get('file')).toBe(file)
      expect(formData.get('group_id')).toBe('7')
      expect(formData.get('mapping')).toBeNull()
      expect(config.onUploadProgress).toBe(onUploadProgress)
    })

    it('confirmTrelloImport sends mapping JSON, name and sha with confirm', async () => {
      const file = new File(['{}'], 'trello.json', { type: 'application/json' })
      mockClient.post.mockResolvedValue({ data: { board: { id: 5 }, summary: {} } })
      const mapping = {
        swimlane_label_ids: ['l1'],
        default_swimlane_name: 'Other',
        include_archived_lists: true,
        add_matched_members: false,
      }
      const result = await confirmTrelloImport(file, { name: 'Roadmap', mapping, fileSha256: 'abc' })

      expect(result.board.id).toBe(5)
      const [url, body, config] = mockClient.post.mock.calls[0]
      expect(url).toBe('/api/v1/boards/import/trello/?confirm=true')
      const formData = body as FormData
      expect(JSON.parse(formData.get('mapping') as string)).toEqual(mapping)
      expect(formData.get('name')).toBe('Roadmap')
      expect(formData.get('file_sha256')).toBe('abc')
      expect(formData.get('group_id')).toBeNull()
      expect(config.timeout).toBe(300000)
    })
  })

  describe('exportBoard', () => {
    it('exportBoardCsv opens correct URL', () => {
      const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
      exportBoardCsv(5)
      expect(openSpy).toHaveBeenCalledWith('http://localhost:8000/api/v1/boards/5/export/', '_blank')
      openSpy.mockRestore()
    })

    it('exportBoardJson opens URL with format=json', () => {
      const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
      exportBoardJson(5)
      expect(openSpy).toHaveBeenCalledWith('http://localhost:8000/api/v1/boards/5/export/?format=json', '_blank')
      openSpy.mockRestore()
    })
  })

  it('getBoardAnalytics calls correct endpoint with params', async () => {
    mockClient.get.mockResolvedValue({ data: { days: 30 } })
    await getBoardAnalytics(2, 30)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/2/analytics/', {
      params: { days: 30 },
    })
  })

  it('getBoardAnalytics sends swimlane_id and label_id when given', async () => {
    mockClient.get.mockResolvedValue({ data: {} })
    await getBoardAnalytics(1, 14, undefined, { swimlaneId: 5, labelId: 9 })
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/1/analytics/', {
      params: { days: 14, swimlane_id: 5, label_id: 9 },
    })
  })

  it('getBoardAnalytics leaves out a null swimlaneId and labelId (#2261)', async () => {
    mockClient.get.mockResolvedValue({ data: {} })
    await getBoardAnalytics(1, 90, undefined, { swimlaneId: null, labelId: null })
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/boards/1/analytics/', { params: { days: 90 } })
  })

  it('getBoardAnalytics omits stalled_days when not specified', async () => {
    mockClient.get.mockResolvedValue({ data: {} })
    await getBoardAnalytics(1)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/1/analytics/', {
      params: { days: 30 },
    })
  })

  it('getBoardAnalytics sends swimlane_id and label_id when given', async () => {
    mockClient.get.mockResolvedValue({ data: {} })
    await getBoardAnalytics(1, 14, undefined, { swimlaneId: 5, labelId: 9 })
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/1/analytics/', {
      params: { days: 14, swimlane_id: 5, label_id: 9 },
    })
  })

  it('createColumn sends POST to board columns endpoint', async () => {
    mockClient.post.mockResolvedValue({ data: { id: 1 } })
    await createColumn(3, { name: 'To Do', color: '#ff0000' })
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/3/columns/', { name: 'To Do', color: '#ff0000' })
  })

  it('reorderColumns sends POST with order array', async () => {
    mockClient.post.mockResolvedValue({ data: [] })
    await reorderColumns(1, [3, 1, 2])
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/1/columns/reorder/', { order: [3, 1, 2] })
  })

  it('createSwimlane sends POST to board swimlanes endpoint', async () => {
    mockClient.post.mockResolvedValue({ data: { id: 1 } })
    await createSwimlane(2, { name: 'Customer A', color: '#00ff00' })
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/2/swimlanes/', { name: 'Customer A', color: '#00ff00' })
  })

  it('moveBoardToGroup sends POST with group_id', async () => {
    mockClient.post.mockResolvedValue({ data: { id: 5, group: 10 } })
    await moveBoardToGroup(5, 10)
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/move-group/', { group_id: 10 })
  })

  it('moveBoardToGroup accepts null to ungroup a board', async () => {
    mockClient.post.mockResolvedValue({ data: { id: 5, group: null } })
    const result = await moveBoardToGroup(5, null)
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/5/move-group/', { group_id: null })
    expect(result).toEqual({ id: 5, group: null })
  })

  it('getBoardSummary calls GET /api/boards/:id/summary/', async () => {
    mockClient.get.mockResolvedValue({ data: { total_cards: 5 } })
    const result = await getBoardSummary(1)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/1/summary/', { signal: undefined })
    expect(result).toEqual({ total_cards: 5 })
  })

  it('getBoardSummary and getBoardAnalytics hand the exact signal to the client (#2776)', async () => {
    const { signal } = new AbortController()
    await getBoardSummary(1, { signal })
    expect(vi.mocked(client.get).mock.lastCall![1]!.signal).toBe(signal)
    await getBoardAnalytics(1, 30, undefined, {}, undefined, { signal })
    expect(vi.mocked(client.get).mock.lastCall![1]!.signal).toBe(signal)
  })

  it('getBoardAnalytics uses default days=30 when not specified', async () => {
    mockClient.get.mockResolvedValue({ data: {} })
    await getBoardAnalytics(1, 30, 14)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/1/analytics/', {
      params: { days: 30, stalled_days: 14 },
    })
  })

  it('updateColumn sends PUT to /api/boards/:id/columns/:colId/', async () => {
    mockClient.put.mockResolvedValue({ data: { id: 10, name: 'In Progress' } })
    await updateColumn(1, 10, { name: 'In Progress' })
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/boards/1/columns/10/', { name: 'In Progress' })
  })

  it('deleteColumn sends DELETE to /api/boards/:id/columns/:colId/', async () => {
    await deleteColumn(1, 10)
    expect(mockClient.delete).toHaveBeenCalledWith('/api/v1/boards/1/columns/10/')
  })

  it('updateSwimlane sends PUT to /api/boards/:id/swimlanes/:swimlaneId/', async () => {
    mockClient.put.mockResolvedValue({ data: { id: 20, name: 'Lane B' } })
    await updateSwimlane(1, 20, { name: 'Lane B' })
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/boards/1/swimlanes/20/', { name: 'Lane B' })
  })

  it('deleteSwimlane sends DELETE to /api/boards/:id/swimlanes/:swimlaneId/', async () => {
    await deleteSwimlane(1, 20)
    expect(mockClient.delete).toHaveBeenCalledWith('/api/v1/boards/1/swimlanes/20/')
  })

  it('reorderSwimlanes sends POST with order array', async () => {
    mockClient.post.mockResolvedValue({ data: [] })
    await reorderSwimlanes(1, [21, 20])
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/1/swimlanes/reorder/', { order: [21, 20] })
  })

  it('listLabels calls GET /api/boards/:id/labels/', async () => {
    mockClient.get.mockResolvedValue({ data: [{ id: 1, name: 'Bug', color: '#EF4444' }] })
    const result = await listLabels(1)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/1/labels/')
    expect(result).toEqual([{ id: 1, name: 'Bug', color: '#EF4444' }])
  })

  it('createLabel sends POST /api/boards/:id/labels/ with data', async () => {
    mockClient.post.mockResolvedValue({ data: { id: 2, name: 'Feature', color: '#3B82F6' } })
    const result = await createLabel(1, { name: 'Feature', color: '#3B82F6' })
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/1/labels/', { name: 'Feature', color: '#3B82F6' })
    expect(result).toEqual({ id: 2, name: 'Feature', color: '#3B82F6' })
  })

  it('setBoardMember calls POST /api/boards/:id/members/ with user_id and role', async () => {
    mockClient.post.mockResolvedValue({ data: { id: 1, user: { id: 7 }, role: 'member' } })
    const result = await setBoardMember(1, 7, 'member')
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/1/members/', { user_id: 7, role: 'member' })
    expect(result).toEqual({ id: 1, user: { id: 7 }, role: 'member' })
  })

  it('removeBoardMember calls DELETE /api/boards/:id/members/:userId/', async () => {
    await removeBoardMember(1, 7)
    expect(mockClient.delete).toHaveBeenCalledWith('/api/v1/boards/1/members/7/')
  })
})

describe('Swimlane custom field API wrappers (#1140)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // The row schema has its own endpoint, not a scoped variant of the card one,
  // so a wrapper pointed at /custom-fields/ would silently edit card fields.
  it('listSwimlaneCustomFieldDefinitions calls GET on the swimlane endpoint', async () => {
    mockClient.get.mockResolvedValue({ data: [{ id: 1 }] })
    const result = await listSwimlaneCustomFieldDefinitions(4)
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/boards/4/swimlane-custom-fields/')
    expect(result).toEqual([{ id: 1 }])
  })

  it('createSwimlaneCustomFieldDefinition sends POST with the definition', async () => {
    const data = { name: 'Region', field_type: 'text' as const, is_admin_only: true }
    mockClient.post.mockResolvedValue({ data: { id: 9, ...data } })
    const result = await createSwimlaneCustomFieldDefinition(4, data)
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/4/swimlane-custom-fields/', data)
    expect(result.id).toBe(9)
  })

  it('updateSwimlaneCustomFieldDefinition sends PATCH to the field', async () => {
    mockClient.patch.mockResolvedValue({ data: { id: 9, show_on_row: true } })
    const result = await updateSwimlaneCustomFieldDefinition(4, 9, { show_on_row: true })
    expect(mockClient.patch).toHaveBeenCalledWith('/api/v1/boards/4/swimlane-custom-fields/9/', { show_on_row: true })
    expect(result.show_on_row).toBe(true)
  })

  it('deleteSwimlaneCustomFieldDefinition sends DELETE to the field', async () => {
    await deleteSwimlaneCustomFieldDefinition(4, 9)
    expect(mockClient.delete).toHaveBeenCalledWith('/api/v1/boards/4/swimlane-custom-fields/9/')
  })

  it('reorderSwimlaneCustomFields sends POST with the id order', async () => {
    mockClient.post.mockResolvedValue({ data: [{ id: 2 }, { id: 1 }] })
    const result = await reorderSwimlaneCustomFields(4, [2, 1])
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/4/swimlane-custom-fields/reorder/', { order: [2, 1] })
    expect(result).toEqual([{ id: 2 }, { id: 1 }])
  })
})

describe('Card API wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('moveCard sends POST with correct payload', async () => {
    mockClient.post.mockResolvedValue({ data: { card: { id: 10 }, movement: { id: 1 } } })
    const payload = { column_id: 2, swimlane_id: 3, position: 0 }
    const result = await moveCard(1, 10, payload)
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/1/cards/10/move/', payload)
    expect(result).toEqual({ card: { id: 10 }, movement: { id: 1 } })
  })

  it('createCard sends POST with card data', async () => {
    const cardData = { column: 1, swimlane: 2, title: 'New Card' }
    mockClient.post.mockResolvedValue({ data: { id: 5, ...cardData } })
    const result = await createCard(1, cardData)
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/boards/1/cards/', cardData)
    expect(result.title).toBe('New Card')
  })
})

// #1444 — board invites.
describe('board invite API (#1444)', () => {
  const api = client as unknown as Record<'get' | 'post' | 'delete', ReturnType<typeof vi.fn>>

  beforeEach(() => { vi.clearAllMocks() })

  it('listBoardInviteLinksPage reads X-Total-Count and X-Truncated (#2339)', async () => {
    api.get.mockResolvedValueOnce({ data: [{ id: 1 }], headers: { 'x-total-count': '61', 'x-truncated': 'true' } })
    expect(await listBoardInviteLinksPage(3)).toEqual({ links: [{ id: 1 }], total: 61, truncated: true })
    expect(api.get).toHaveBeenCalledWith('/api/v1/boards/3/invite-links/')
    // Absent headers fall back to the array length and not-truncated.
    api.get.mockResolvedValueOnce({ data: [{ id: 1 }, { id: 2 }], headers: {} })
    expect(await listBoardInviteLinksPage(3)).toEqual({ links: [{ id: 1 }, { id: 2 }], total: 2, truncated: false })
  })

  it('lists, sends and revokes against the board invite-links routes', async () => {
    api.get.mockResolvedValue({ data: [{ id: 1 }] })
    expect(await listBoardInviteLinks(3)).toEqual([{ id: 1 }])
    expect(api.get).toHaveBeenCalledWith('/api/v1/boards/3/invite-links/')

    api.post.mockResolvedValue({ data: { detail: 'Invite sent', sent_to: 'a@b.co' } })
    const payload = { email: 'a@b.co', role: 'viewer' as const, expiry_days: 30 as const }
    expect(await sendBoardInviteEmail(3, payload)).toEqual({ detail: 'Invite sent', sent_to: 'a@b.co' })
    expect(api.post).toHaveBeenCalledWith('/api/v1/boards/3/invite-links/send/', payload)

    await revokeBoardInviteLink(3, 8)
    expect(api.delete).toHaveBeenCalledWith('/api/v1/boards/3/invite-links/8/')
  })

  it('creates a shareable link with POST /boards/<id>/invite-links/ (#439)', async () => {
    api.post.mockResolvedValue({ data: { id: 5, token: 'vbnb_raw' } })
    const payload = { role: 'collaborator' as const, expiry_days: 7 as const, single_use: true }
    expect(await createBoardInviteLink(3, payload)).toEqual({ id: 5, token: 'vbnb_raw' })
    expect(api.post).toHaveBeenCalledWith('/api/v1/boards/3/invite-links/', payload)
  })

  it('previews and joins through /boards/join/<token>/', async () => {
    api.get.mockResolvedValue({ data: { board_id: 3, board_name: 'B', role: 'member', can_register: true } })
    expect((await resolveBoardJoinToken('vbnb_x')).board_name).toBe('B')
    expect(api.get).toHaveBeenCalledWith('/api/v1/boards/join/vbnb_x/')

    api.post.mockResolvedValue({ data: { board_id: 3, board_name: 'B', role: 'member', created: true } })
    expect((await joinBoard('vbnb_x')).created).toBe(true)
    expect(api.post).toHaveBeenCalledWith('/api/v1/boards/join/vbnb_x/')
  })

  it('accepts real vbnb_ tokens unchanged', async () => {
    api.get.mockResolvedValue({ data: {} })
    api.post.mockResolvedValue({ data: {} })
    const t = 'vbnb_' + 'ab12'.repeat(10)
    await resolveBoardJoinToken(t)
    await joinBoard(t)
    expect(api.get).toHaveBeenCalledWith(`/api/v1/boards/join/${t}/`)
    expect(api.post).toHaveBeenCalledWith(`/api/v1/boards/join/${t}/`)
  })

  it.each(['..', 'a/b', 'a%2F', ''])('rejects join token %j without calling the client', async (t) => {
    api.get.mockClear()
    api.post.mockClear()
    await expect(resolveBoardJoinToken(t)).rejects.toThrow('Invalid join token')
    await expect(joinBoard(t)).rejects.toThrow('Invalid join token')
    expect(api.get).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
  })
})

describe('getCustomFieldDefinition (#2202)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('GETs one card field definition from the board custom-fields route', async () => {
    vi.mocked(client.get).mockResolvedValueOnce({ data: { id: 7, has_values: false } })
    await expect(getCustomFieldDefinition(3, 7)).resolves.toEqual({ id: 7, has_values: false })
    expect(client.get).toHaveBeenCalledWith('/api/v1/boards/3/custom-fields/7/')
  })
})

// #1759: request shape for wrappers that were only ever mocked by component tests.
describe('export history and card custom field definitions (#1759)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('startBoardPreview POSTs the subject, or the default sentinel (#3202)', async () => {
    vi.mocked(client.post).mockResolvedValueOnce({ data: { deciding_layer: 'own_switch' } })
    await expect(startBoardPreview(3, 7)).resolves.toEqual({ deciding_layer: 'own_switch' })
    expect(client.post).toHaveBeenCalledWith('/api/v1/boards/3/preview/', { subject: 7 })
    await startBoardPreview(3, 'default')
    expect(client.post).toHaveBeenLastCalledWith('/api/v1/boards/3/preview/', { subject: 'default' })
  })

  it('getBoardPreviewHistory GETs the preview history with the offset paging params (#3202)', async () => {
    // The server's OffsetCountPagination envelope: count, offset, page_size, results (no next/previous).
    const page = { count: 51, offset: 50, page_size: 50, results: [] }
    vi.mocked(client.get).mockResolvedValueOnce({ data: page })
    const got = await getBoardPreviewHistory(3, { offset: 50, page_size: 50 })
    expect(got).toEqual(page)
    expect(got.offset + got.page_size).toBeGreaterThan(got.count)
    expect(client.get).toHaveBeenCalledWith('/api/v1/boards/3/preview-history/', { params: { offset: 50, page_size: 50 } })
    vi.mocked(client.get).mockResolvedValueOnce({ data: { ...page, offset: 0 } })
    await getBoardPreviewHistory(3)
    expect(client.get).toHaveBeenLastCalledWith('/api/v1/boards/3/preview-history/', { params: {} })
  })

  it('getBoardExportHistory GETs the board export history with the paging params', async () => {
    const page = { results: [], count: 0, next: null, previous: null }
    vi.mocked(client.get).mockResolvedValueOnce({ data: page })
    await expect(getBoardExportHistory(3, { page: 2 })).resolves.toEqual(page)
    expect(client.get).toHaveBeenCalledWith('/api/v1/boards/3/export-history/', { params: { page: 2 } })
  })

  it('listCustomFieldDefinitions GETs the card custom-fields route', async () => {
    vi.mocked(client.get).mockResolvedValueOnce({ data: [{ id: 7 }] })
    await expect(listCustomFieldDefinitions(3)).resolves.toEqual([{ id: 7 }])
    expect(client.get).toHaveBeenCalledWith('/api/v1/boards/3/custom-fields/')
  })

  it('createCustomFieldDefinition POSTs the definition', async () => {
    const data = { name: 'Stage', field_type: 'dropdown' as const, choices: ['a', 'b'] }
    vi.mocked(client.post).mockResolvedValueOnce({ data: { id: 7 } })
    await expect(createCustomFieldDefinition(3, data)).resolves.toEqual({ id: 7 })
    expect(client.post).toHaveBeenCalledWith('/api/v1/boards/3/custom-fields/', data)
  })

  it('updateCustomFieldDefinition PATCHes the one field', async () => {
    vi.mocked(client.patch).mockResolvedValueOnce({ data: { id: 7 } })
    await expect(updateCustomFieldDefinition(3, 7, { show_on_card: true })).resolves.toEqual({ id: 7 })
    expect(client.patch).toHaveBeenCalledWith('/api/v1/boards/3/custom-fields/7/', { show_on_card: true })
  })

  it('getChoiceUsage GETs the counts of one field (#3489)', async () => {
    vi.mocked(client.get).mockResolvedValueOnce({ data: { choices: [] } })
    await expect(getChoiceUsage(3, 7)).resolves.toEqual({ choices: [] })
    expect(client.get).toHaveBeenCalledWith('/api/v1/boards/3/custom-fields/7/choice-usage/')
  })

  it('deleteCustomFieldDefinition DELETEs the one field', async () => {
    await deleteCustomFieldDefinition(3, 7)
    expect(client.delete).toHaveBeenCalledWith('/api/v1/boards/3/custom-fields/7/')
  })

  it('reorderCustomFields POSTs the id order', async () => {
    vi.mocked(client.post).mockResolvedValueOnce({ data: [{ id: 2 }, { id: 1 }] })
    await expect(reorderCustomFields(3, [2, 1])).resolves.toEqual([{ id: 2 }, { id: 1 }])
    expect(client.post).toHaveBeenCalledWith('/api/v1/boards/3/custom-fields/reorder/', { order: [2, 1] })
  })
})

// #2549: the columns list is limit/offset paged ({count, offset, page_size, results}, no `next`); the Needed
// options must cover every later column on a larger board.
describe('getColumns (#2549)', () => {
  const col = (id: number) => ({ id, name: `C${id}`, position: id })
  beforeEach(() => { vi.mocked(client.get).mockReset() })

  it('advances offset across every page of a board with more than 50 columns', async () => {
    const all = Array.from({ length: 70 }, (_, i) => col(i + 1))
    vi.mocked(client.get)
      .mockResolvedValueOnce({ data: { count: 70, offset: 0, page_size: 50, results: all.slice(0, 50) } })
      .mockResolvedValueOnce({ data: { count: 70, offset: 50, page_size: 50, results: all.slice(50) } })
    const cols = await getColumns(7)
    expect(cols).toHaveLength(70)
    expect(cols[69].id).toBe(70)
    expect(vi.mocked(client.get)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(client.get).mock.calls[0]).toEqual(['/api/v1/boards/7/columns/', { params: { offset: 0, page_size: 200 } }])
    expect(vi.mocked(client.get).mock.calls[1]).toEqual(['/api/v1/boards/7/columns/', { params: { offset: 50, page_size: 200 } }])
  })

  it('returns a bare list as is, without a second request', async () => {
    vi.mocked(client.get).mockResolvedValueOnce({ data: [col(1), col(2)] })
    expect(await getColumns(7)).toHaveLength(2)
    expect(vi.mocked(client.get)).toHaveBeenCalledTimes(1)
  })
})
