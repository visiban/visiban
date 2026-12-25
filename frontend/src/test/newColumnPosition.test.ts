import { describe, it, expect } from 'vitest'
import { newColumnPositionText, newSwimlanePositionText } from '../utils/newColumnPosition'
import type { Column } from '../types'

// #3477 — the Add Column dialog's "where will it go" line.
const cols = (...names: string[]) => names.map((name, i) => ({ id: i + 1, name }) as Column)
const board = cols('Backlog', 'In Progress', 'Done')

describe('newColumnPositionText', () => {
  it('names the last column when appending or inserting after it', () => {
    expect(newColumnPositionText(board, null)).toBe('Goes at the end, after “Done”.')
    expect(newColumnPositionText(board, 3)).toBe('Goes at the end, after “Done”.')
  })

  it('names the first column when inserting before it', () => {
    expect(newColumnPositionText(board, 0)).toBe('Goes at the start, before “Backlog”.')
  })

  it('names both neighbors when inserting between two columns', () => {
    expect(newColumnPositionText(board, 1)).toBe('Goes between “Backlog” and “In Progress”.')
    expect(newColumnPositionText(board, 2)).toBe('Goes between “In Progress” and “Done”.')
  })

  it('clamps an index left out of range by columns deleted mid-session', () => {
    expect(newColumnPositionText(board, 9)).toBe('Goes at the end, after “Done”.')
    expect(newColumnPositionText(board, -1)).toBe('Goes at the start, before “Backlog”.')
  })

  it('says nothing on a board with no columns', () => {
    expect(newColumnPositionText([], null)).toBeNull()
    expect(newColumnPositionText([], 0)).toBeNull()
  })
})

describe('newSwimlanePositionText (#3481)', () => {
  it('words lanes the same way', () => {
    const lanes = [{ name: 'Acme' }, { name: 'Globex' }]
    expect(newSwimlanePositionText(lanes, null)).toBe('Goes at the end, after “Globex”.')
    expect(newSwimlanePositionText(lanes, 0)).toBe('Goes at the start, before “Acme”.')
    expect(newSwimlanePositionText(lanes, 1)).toBe('Goes between “Acme” and “Globex”.')
    expect(newSwimlanePositionText([], 0)).toBeNull()
  })
})
