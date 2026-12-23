import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../api/client', () => ({ default: { get: vi.fn() } }))

import client from '../api/client'
import { exportBoardMovementsCsv } from '../api/boards'

const get = vi.mocked(client.get)

describe('exportBoardMovementsCsv (#3383)', () => {
  beforeEach(() => get.mockReset())

  it('asks the movements endpoint for a CSV blob with the filters', async () => {
    get.mockResolvedValue({ data: 'b', headers: { 'content-disposition': 'attachment; filename="h.csv"' } })
    await expect(exportBoardMovementsCsv(3, { swimlane_id: '2' })).resolves.toEqual({ blob: 'b', filename: 'h.csv' })
    expect(get).toHaveBeenCalledWith('/api/v1/boards/3/movements/', { params: { swimlane_id: '2', export: 'csv' }, responseType: 'blob' })
  })

  it('falls back to a board-specific filename', async () => {
    get.mockResolvedValue({ data: 'b', headers: {} })
    await expect(exportBoardMovementsCsv(3)).resolves.toMatchObject({ filename: 'board-3-movement-history.csv' })
  })
})
