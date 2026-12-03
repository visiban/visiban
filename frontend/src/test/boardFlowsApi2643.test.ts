import { describe, it, expect, vi } from 'vitest'

const mockGet = vi.fn()
vi.mock('../api/client', () => ({ default: { get: (...args: unknown[]) => mockGet(...args) } }))

import { listBoardFlows } from '../api/boards'

describe('listBoardFlows (#2643)', () => {
  it('reads the links from GET /boards/flows/', async () => {
    mockGet.mockResolvedValueOnce({ data: { links: [{ upstream: 1, downstream: 2 }] } })
    await expect(listBoardFlows()).resolves.toEqual([{ upstream: 1, downstream: 2 }])
    expect(mockGet).toHaveBeenCalledWith('/api/v1/boards/flows/')
  })

  it('reads an answer without links as no pairs', async () => {
    mockGet.mockResolvedValueOnce({ data: [{ id: 1 }] })
    await expect(listBoardFlows()).resolves.toEqual([])
  })
})
