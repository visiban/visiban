import { beforeEach, describe, expect, it, vi } from 'vitest'

const put = vi.fn()
vi.mock('../api/client', () => ({ default: { put: (...args: unknown[]) => put(...args) } }))

import { saveColumnConfiguration, saveColumnStage } from '../api/boards'

describe('column configuration API (#3116)', () => {
  beforeEach(() => put.mockReset())

  it('PUTs every section to the configuration endpoint and returns column and remapped', async () => {
    const remapped = [{ id: 7, gates_passed: 0, version: 3, archived: true }]
    put.mockResolvedValue({ data: { column: { id: 2 }, remapped } })
    const body = {
      column: { name: 'Build' },
      stage: { tracks: [4, 'qa'], not_applicable: [{ swimlane_id: 1, field_id: 'qa' }] },
      tracks_fields: [{ ref: 'qa', name: 'QA' }],
      base: { column: { name: 'Old' } },
    }
    const res = await saveColumnConfiguration(9, 2, body)
    expect(put).toHaveBeenCalledWith('/api/v1/boards/9/columns/2/configuration/', body)
    expect(res.remapped[0].archived).toBe(true)
  })

  it('keeps the stage PUT unchanged', async () => {
    put.mockResolvedValue({ data: { column: { id: 2 }, remapped: [] } })
    await saveColumnStage(9, 2, { sub_columns: [] })
    expect(put).toHaveBeenCalledWith('/api/v1/boards/9/columns/2/stage/', { sub_columns: [] })
  })
})
