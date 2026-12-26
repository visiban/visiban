import { describe, it, expect } from 'vitest'
import { columnPositionOptions, defaultColumnIndex, newSwimlanePositionText, placementIndex } from '../utils/newColumnPosition'

// #3527 — where the Add Column dialog puts the new column.
const board = ['Backlog', 'In Progress', 'Done'].map((name, i) => ({ id: i + 1, name }))
const flags = (...done: boolean[]) => done.map((is_done) => ({ is_done }))

describe('defaultColumnIndex', () => {
  it.each([
    ['before the done column', flags(false, false, true), 2],
    ['before the whole trailing done run', flags(false, false, true, true), 2],
    ['at the end when no column is done', flags(false, false), 2],
    ['at the end when the done column is not last', flags(false, true, false), 3],
    ['at the start when every column is done', flags(true), 0],
    ['at the start on a board with no columns', flags(), 0],
  ])('goes %s', (_name, columns, at) => {
    expect(defaultColumnIndex(columns)).toBe(at)
  })
})

describe('placementIndex', () => {
  const cols = (...ids: number[]) => ids.map((id) => ({ id }))

  it('goes right of the neighbor, wherever that column is now', () => {
    expect(placementIndex(cols(1, 2, 3), [1, 2])).toBe(2)
    expect(placementIndex(cols(9, 1, 2, 3), [1, 2])).toBe(3)
    expect(placementIndex(cols(2, 1, 3), [1, 2])).toBe(1)
  })

  it('falls back to the nearest surviving column to the left, else the start', () => {
    expect(placementIndex(cols(1, 3), [1, 2])).toBe(1)
    expect(placementIndex(cols(3, 4), [1, 2])).toBe(0)
    expect(placementIndex(cols(1, 2), [])).toBe(0)
  })
})

describe('columnPositionOptions', () => {
  it('lists the start and each column, the last one worded as the end', () => {
    expect(columnPositionOptions(board)).toEqual([
      { value: 'start', label: 'At the start' },
      { value: '1', label: 'After “Backlog”' },
      { value: '2', label: 'After “In Progress”' },
      { value: '3', label: 'At the end, after “Done”' },
    ])
  })

  it('offers nothing on a board with no columns', () => {
    expect(columnPositionOptions([])).toEqual([])
  })
})

describe('newSwimlanePositionText (#3481)', () => {
  const lanes = [{ name: 'Acme' }, { name: 'Globex' }, { name: 'Initech' }]

  it('names the neighbors at the index the insert uses', () => {
    expect(newSwimlanePositionText(lanes, null)).toBe('Goes at the end, after “Initech”.')
    expect(newSwimlanePositionText(lanes, 3)).toBe('Goes at the end, after “Initech”.')
    expect(newSwimlanePositionText(lanes, 0)).toBe('Goes at the start, before “Acme”.')
    expect(newSwimlanePositionText(lanes, 1)).toBe('Goes between “Acme” and “Globex”.')
  })

  it('clamps an index left out of range by lanes deleted mid-session', () => {
    expect(newSwimlanePositionText(lanes, 9)).toBe('Goes at the end, after “Initech”.')
    expect(newSwimlanePositionText(lanes, -1)).toBe('Goes at the start, before “Acme”.')
  })

  it('says nothing on a board with no lanes', () => {
    expect(newSwimlanePositionText([], null)).toBeNull()
    expect(newSwimlanePositionText([], 0)).toBeNull()
  })
})
