import { beforeEach, describe, expect, it, vi } from 'vitest'

const put = vi.fn()
vi.mock('../api/client', () => ({ default: { put: (...args: unknown[]) => put(...args) } }))

import { saveColumnConfiguration, saveColumnStage } from '../api/boards'
import { configurationValueText, movedCardsPhrase, savedMovesLine, stageExceptionsSeen } from '../utils/columnSettings'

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

describe('Column configuration footer and conflict text (#3116)', () => {
  const col = { name: 'Discovery', sub_columns: [{ id: 1, uid: 'a', position: 0, name: 'Doing' }, { id: 2, uid: 'b', position: 1, name: 'Ready' }] }

  it('movedCardsPhrase leaves out a zero part', () => {
    expect(movedCardsPhrase(3, 0)).toBe('3 cards')
    expect(movedCardsPhrase(1, 1)).toBe('1 card and 1 archived card')
    expect(movedCardsPhrase(0, 2)).toBe('2 archived cards')
    expect(movedCardsPhrase(0, 0)).toBe('0 cards')
  })

  it('savedMovesLine reads the server remap, per target sub-column', () => {
    expect(savedMovesLine([], col)).toBe('Saved')
    expect(savedMovesLine([
      { id: 1, gates_passed: 1, version: 2 },
      { id: 2, gates_passed: 0, version: 2, archived: true },
      { id: 3, gates_passed: 0, version: 2 },
      { id: 4, gates_passed: 9, version: 2 },
    ], col)).toBe('Saved · 1 card and 1 archived card moved to Doing; 2 cards moved to Ready')
    // A pure reorder re-indexes cards without moving any: only `moved` entries count (#3116).
    expect(savedMovesLine([
      { id: 1, gates_passed: 0, version: 2, moved: false },
      { id: 2, gates_passed: 0, version: 2, moved: false },
      { id: 3, gates_passed: 1, version: 2, moved: false },
    ], col)).toBe('Saved')
    expect(savedMovesLine([
      { id: 1, gates_passed: 0, version: 2, moved: true },
      { id: 2, gates_passed: 1, version: 2, moved: false },
    ], col)).toBe('Saved · 1 card moved to Doing')
    // A column the save made plain names the column.
    expect(savedMovesLine([{ id: 1, gates_passed: 0, version: 2 }], { name: 'Discovery', sub_columns: [] })).toBe('Saved · 1 card moved to Discovery')
  })

  it('configurationValueText shows values the way the 409 message names them', () => {
    expect(configurationValueText('wip_limit', null)).toBe('none')
    expect(configurationValueText('is_done', true)).toBe('Yes')
    expect(configurationValueText('allow_card_creation', false)).toBe('No')
    expect(configurationValueText('wip_limit', 5)).toBe('5')
    expect(configurationValueText('last_sub_column_is_work', true)).toBe('Work')
    expect(configurationValueText('last_sub_column_is_work', false)).toBe('Waiting')
    expect(configurationValueText('sub_columns', [])).toBe('none')
    expect(configurationValueText('sub_columns', [{ id: 1, name: 'A' }, { name: 'B' }])).toBe('A, B')
    expect(configurationValueText('tracks', [41, 42, 'row-3'], (id) => (id === 41 ? 'Technical' : undefined))).toBe('Technical, field 42, row-3')
    expect(configurationValueText('tracks', [])).toBe('none')
    expect(configurationValueText('not_applicable', [])).toBe('none')
    expect(configurationValueText('not_applicable', [{ swimlane_id: 1, field_id: 2 }])).toBe('1 exception')
    expect(configurationValueText('not_applicable', [{ swimlane_id: 1, field_id: 2 }, { swimlane_id: 3, field_id: 2 }])).toBe('2 exceptions')
    expect(configurationValueText('policy', { entry: ['a'], done: [] })).toBe('1 entry criterion, 0 done criteria ("a")')
    expect(configurationValueText('policy', { entry: [], done: [], mode: 'confirm' })).toBe('0 entry criteria, 0 done criteria, mover confirms')
    expect(configurationValueText('other', { a: 1 })).toBe('{"a":1}')
  })
})

describe('stageExceptionsSeen (#3116)', () => {
  it('lists the lanes\' marks on this column\'s tracks only, sorted by lane then field', () => {
    const column = { tracks: [{ field_id: 7, name: 'QA', position: 0 }, { field_id: 3, name: 'Docs', position: 1 }] }
    const lanes = [
      { id: 9, not_applicable_field_ids: [7, 3, 50] },
      { id: 2, not_applicable_field_ids: [7] },
      { id: 4 },
    ]
    expect(stageExceptionsSeen(column as never, lanes)).toEqual([
      { swimlane_id: 2, field_id: 7 }, { swimlane_id: 9, field_id: 3 }, { swimlane_id: 9, field_id: 7 },
    ])
    expect(stageExceptionsSeen({ tracks: undefined } as never, lanes)).toEqual([])
    expect(stageExceptionsSeen(column as never, undefined)).toEqual([])
  })
})
