import { describe, expect, it } from 'vitest'
import { childColumnRulesLine, columnRulesById, columnRulesLine } from '../utils/columnRulesLine'

const col = (o: Record<string, unknown> = {}) => ({ id: 1, name: 'Review', is_done: false, wip_limit: null, ...o }) as never
const board = (o: Record<string, unknown> = {}) => ({ staleness_threshold_days: 14, custom_field_definitions: [{ uid: 'f1', name: 'Design link' }, { uid: 'f2', name: 'Owner' }, { uid: 'f3', name: 'Size' }], ...o }) as never

describe('columnRulesLine (#3198)', () => {
  it('joins entry needs, WIP and staleness on one line', () => {
    expect(columnRulesLine(col({ entry_requirements: [{ field_uid: 'f1' }], wip_limit: 5 }), board())).toBe('Needs Design link · WIP limit 5 · Stale after 14 days')
  })
  it('caps the named fields', () => {
    expect(columnRulesLine(col({ entry_requirements: [{ field_uid: 'f1' }, { field_uid: 'f2' }, { field_uid: 'f3' }] }), board())).toBe('Needs Design link, Owner +1 · Stale after 14 days')
  })
  it('counts requirements it cannot name', () => {
    expect(columnRulesLine(col({ entry_requirements: [{ field_set_uid: 's' }, { field_set_uid: 't' }] }), board())).toContain('2 entry requirements ·')
  })
  it('names what a column needs in every mode, and nothing when its requirements are off (#3520)', () => {
    const needs = { entry_requirements: [{ field_uid: 'f1' }], is_done: true }
    for (const mode of ['warn', 'block', 'hard']) {
      expect(columnRulesLine(col({ ...needs, entry_enforcement: mode }), board())).toBe('Needs Design link')
    }
    expect(columnRulesLine(col({ ...needs, entry_enforcement: null }), board())).toBe('No rules')
    expect(columnRulesLine(col({ ...needs, entry_enforcement: null, wip_limit: 5 }), board())).toBe('WIP limit 5')
    // The unnamed count is the same claim, so it goes too.
    expect(columnRulesLine(col({ entry_requirements: [{ field_set_uid: 's' }], entry_enforcement: null, is_done: true }), board())).toBe('No rules')
  })
  it('uses the column override, singular days, and says No rules for a done column with nothing', () => {
    expect(columnRulesLine(col({ effective_staleness_threshold_days: 1 }), board())).toBe('Stale after 1 day')
    expect(columnRulesLine(col({ is_done: true }), board())).toBe('No rules')
  })
  it('has a line for every column', () => {
    const m = columnRulesById({ ...(board() as object), columns: [col({ id: 1 }), col({ id: 2, is_done: true })] } as never)
    expect([...m.keys()]).toEqual([1, 2])
  })
})

describe('childColumnRulesLine (#3218)', () => {
  const child = (o: Record<string, unknown> = {}) => ({ id: 1, name: 'Review', color: '', is_done: false, wip_limit: null, card_count: 0, ...o }) as never
  it("names the child board's fields and takes the server's threshold", () => {
    expect(childColumnRulesLine(child({ entry_requirements: [{ field_uid: 'f1' }], wip_limit: 3, effective_staleness_threshold_days: 2 }), [{ uid: 'f1', name: 'Design link' }])).toBe('Needs Design link · WIP limit 3 · Stale after 2 days')
  })
  it("leaves out a child column's requirements when they are off (#3520)", () => {
    const fields = [{ uid: 'f1', name: 'Design link' }]
    expect(childColumnRulesLine(child({ entry_requirements: [{ field_uid: 'f1' }], entry_enforcement: null }), fields)).toBe('No rules')
    expect(childColumnRulesLine(child({ entry_requirements: [{ field_uid: 'f1' }], entry_enforcement: 'warn' }), fields)).toBe('Needs Design link')
  })
  it('still names them when an older server does not send the mode: "No rules" could be wrong (#3520)', () => {
    expect(childColumnRulesLine(child({ entry_requirements: [{ field_uid: 'f1' }] }), [{ uid: 'f1', name: 'Design link' }])).toBe('Needs Design link')
  })
  it('never guesses a threshold the read did not send, and counts unnamed requirements', () => {
    expect(childColumnRulesLine(child(), undefined)).toBe('No rules')
    expect(childColumnRulesLine(child({ entry_requirements: [{ field_uid: 'gone' }] }), undefined)).toBe('1 entry requirement')
  })
})
